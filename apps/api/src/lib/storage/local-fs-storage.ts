import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppError } from '@stratosfera/shared';
import { z } from 'zod';
import {
  type ObjectHead,
  ObjectNotFoundError,
  type ObjectStorage,
  ObjectTooLargeError,
  type PresignUploadInput,
  type PresignedUploadTarget,
  readBounded,
} from './object-storage';

/** Same-origin path served by `PUT /api/v1/knowledge/uploads/:token` (dev / CI only). */
export const LOCAL_UPLOAD_PATH_PREFIX = '/api/v1/knowledge/uploads/';

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/;

const TokenClaimsSchema = z.object({
  k: z.string().regex(KEY_PATTERN).max(512),
  ct: z.string().min(1).max(200),
  mb: z.number().int().positive(),
  exp: z.number().int().positive(),
});

const MetaSchema = z.object({ contentType: z.string() });

export interface UploadClaims {
  key: string;
  contentType: string;
  maxBytes: number;
}

/** Derives the upload-token HMAC key from the access-token secret (domain-separated). */
export function deriveUploadSigningKey(secret: Uint8Array): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'stratosfera-upload-v1', 32));
}

class ByteLimit extends Transform {
  total = 0;

  constructor(private readonly maxBytes: number) {
    super();
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, callback: TransformCallback): void {
    this.total += chunk.byteLength;
    if (this.total > this.maxBytes) {
      callback(new ObjectTooLargeError(this.maxBytes));
      return;
    }
    callback(null, chunk);
  }
}

export interface LocalFsObjectStorageOptions {
  rootDir: string;
  /** Required only by processes that issue upload URLs (the API, not the worker). */
  signingKey?: Buffer;
  now?: () => Date;
}

/**
 * Local filesystem storage for dev / CI (used when S3_BUCKET is unset).
 * Presigned uploads are HMAC-signed, short-lived tokens for a same-origin
 * relative URL, so uploads work through the Next.js rewrite from any device.
 */
export class LocalFsObjectStorage implements ObjectStorage {
  readonly kind = 'local' as const;
  private readonly root: string;
  private readonly signingKey: Buffer | undefined;
  private readonly now: () => Date;

  constructor(options: LocalFsObjectStorageOptions) {
    this.root = path.resolve(options.rootDir);
    this.signingKey = options.signingKey;
    this.now = options.now ?? (() => new Date());
  }

  private pathFor(key: string): string {
    if (!KEY_PATTERN.test(key) || key.split('/').some((seg) => seg === '..' || seg === '.')) {
      throw new Error('Invalid storage key');
    }
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error('Invalid storage key');
    return full;
  }

  private sign(payload: string): string {
    if (this.signingKey === undefined) throw new Error('Upload signing key not configured');
    return createHmac('sha256', this.signingKey).update(payload).digest('base64url');
  }

  createPresignedUpload(input: PresignUploadInput): Promise<PresignedUploadTarget> {
    this.pathFor(input.key);
    const expiresAt = new Date(this.now().getTime() + input.expiresInSec * 1000);
    const claims: z.infer<typeof TokenClaimsSchema> = {
      k: input.key,
      ct: input.contentType,
      mb: input.maxBytes,
      exp: Math.floor(expiresAt.getTime() / 1000),
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const token = `${payload}.${this.sign(payload)}`;
    return Promise.resolve({
      url: `${LOCAL_UPLOAD_PATH_PREFIX}${token}`,
      method: 'PUT',
      headers: { 'content-type': input.contentType },
      expiresAt,
    });
  }

  /** Verifies signature + expiry; throws a client-safe AppError otherwise. */
  verifyUploadToken(token: string): UploadClaims {
    const invalid = () => new AppError('FORBIDDEN', 'Upload link is invalid or has expired');
    const [payload, signature, ...rest] = token.split('.');
    if (payload === undefined || signature === undefined || rest.length > 0) throw invalid();
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid();
    let json: unknown;
    try {
      json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch (err: unknown) {
      throw new AppError('FORBIDDEN', 'Upload link is invalid or has expired', { cause: err });
    }
    const claims = TokenClaimsSchema.safeParse(json);
    if (!claims.success) throw invalid();
    if (claims.data.exp * 1000 <= this.now().getTime()) throw invalid();
    return { key: claims.data.k, contentType: claims.data.ct, maxBytes: claims.data.mb };
  }

  /**
   * Streams `source` to `key` with a hard byte cutoff. Writes to a temp file
   * and renames on success; the temp file is removed if the client aborts,
   * the stream errors, or the limit is exceeded.
   */
  async writeFromStream(
    key: string,
    contentType: string,
    source: NodeJS.ReadableStream,
    maxBytes: number,
  ): Promise<number> {
    const target = this.pathFor(key);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.upload-${randomUUID()}.tmp`;
    const limit = new ByteLimit(maxBytes);
    try {
      await pipeline(source, limit, createWriteStream(temp, { flags: 'wx' }));
      await writeFile(`${target}.meta.json`, JSON.stringify({ contentType }));
      await rename(temp, target);
    } catch (err: unknown) {
      await rm(temp, { force: true });
      throw err;
    }
    return limit.total;
  }

  async putObject(input: { key: string; contentType: string; body: Buffer }): Promise<void> {
    const target = this.pathFor(input.key);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.put-${randomUUID()}.tmp`;
    try {
      await writeFile(temp, input.body, { flag: 'wx' });
      await writeFile(`${target}.meta.json`, JSON.stringify({ contentType: input.contentType }));
      await rename(temp, target);
    } catch (err: unknown) {
      await rm(temp, { force: true });
      throw err;
    }
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    const target = this.pathFor(key);
    let size: number;
    try {
      size = (await stat(target)).size;
    } catch (err: unknown) {
      if (isNotFound(err)) return null;
      throw err;
    }
    let contentType: string | null = null;
    try {
      const meta = MetaSchema.safeParse(JSON.parse(await readFile(`${target}.meta.json`, 'utf8')));
      contentType = meta.success ? meta.data.contentType : null;
    } catch (err: unknown) {
      if (!isNotFound(err) && !(err instanceof SyntaxError)) throw err;
    }
    return { exists: true, sizeBytes: size, contentType };
  }

  async getObjectBuffer(key: string, maxBytes: number): Promise<Buffer> {
    const target = this.pathFor(key);
    try {
      const { size } = await stat(target);
      if (size > maxBytes) throw new ObjectTooLargeError(maxBytes);
    } catch (err: unknown) {
      if (isNotFound(err)) throw new ObjectNotFoundError();
      throw err;
    }
    return readBounded(createReadStream(target), maxBytes);
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.pathFor(key);
    await Promise.all([rm(target, { force: true }), rm(`${target}.meta.json`, { force: true })]);
  }
}

function isNotFound(err: unknown): boolean {
  return err instanceof Error && Reflect.get(err, 'code') === 'ENOENT';
}
