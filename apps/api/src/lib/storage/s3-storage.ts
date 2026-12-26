import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { addAbortSignal, Readable } from 'node:stream';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  type ObjectHead,
  ObjectNotFoundError,
  type ObjectStorage,
  ObjectTooLargeError,
  type PresignUploadInput,
  type PresignedUploadTarget,
  readBounded,
} from './object-storage';

export interface S3ObjectStorageOptions {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Custom endpoint for Cloudflare R2 / MinIO (`https://<account>.r2.cloudflarestorage.com`). */
  endpoint?: string;
  forcePathStyle?: boolean;
  now?: () => Date;
  /** Whole read of one object. AI replies wait for it while holding their 120 s lease. */
  readTimeoutMs?: number;
}

function isMissing(err: unknown): boolean {
  return (
    err instanceof S3ServiceException &&
    (err.name === 'NotFound' || err.name === 'NoSuchKey' || err.$metadata.httpStatusCode === 404)
  );
}

/** AWS S3 / Cloudflare R2 (S3-compatible) storage via AWS SDK v3. */
export class S3ObjectStorage implements ObjectStorage {
  readonly kind = 's3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly now: () => Date;
  private readonly readTimeoutMs: number;

  constructor(options: S3ObjectStorageOptions) {
    this.readTimeoutMs = options.readTimeoutMs ?? 8_000;
    this.bucket = options.bucket;
    this.now = options.now ?? (() => new Date());
    this.client = new S3Client({
      region: options.region,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      ...(options.endpoint !== undefined && { endpoint: options.endpoint }),
      forcePathStyle: options.forcePathStyle ?? false,
    });
  }

  async createPresignedUpload(input: PresignUploadInput): Promise<PresignedUploadTarget> {
    // Content-Type and the exact Content-Length are part of the signature:
    // S3/R2 rejects any PUT with a different type or size.
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: input.key,
      ContentType: input.contentType,
      ContentLength: input.maxBytes,
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn: input.expiresInSec,
      signableHeaders: new Set(['content-type', 'content-length']),
    });
    return {
      url,
      method: 'PUT',
      headers: { 'content-type': input.contentType },
      expiresAt: new Date(this.now().getTime() + input.expiresInSec * 1000),
    };
  }

  async putObject(input: { key: string; contentType: string; body: Buffer }): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: input.key,
        ContentType: input.contentType,
        Body: input.body,
      }),
    );
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return {
        exists: true,
        sizeBytes: head.ContentLength ?? 0,
        contentType: head.ContentType ?? null,
      };
    } catch (err: unknown) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async getObjectBuffer(key: string, maxBytes: number): Promise<Buffer> {
    // The SDK has no default timeout. Covers the headers and the whole body.
    const signal = AbortSignal.timeout(this.readTimeoutMs);
    let body: Readable;
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
        abortSignal: signal,
      });
      // In Node the SDK body is an http.IncomingMessage (a Readable).
      if (!(res.Body instanceof Readable)) throw new Error('Unexpected S3 response body');
      body = res.Body;
      if (res.ContentLength !== undefined && res.ContentLength > maxBytes) {
        // Release the socket without draining the oversized payload.
        body.destroy();
        throw new ObjectTooLargeError(maxBytes);
      }
    } catch (err: unknown) {
      if (isMissing(err)) throw new ObjectNotFoundError();
      throw err;
    }
    return readBounded(addAbortSignal(signal, body), maxBytes);
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
