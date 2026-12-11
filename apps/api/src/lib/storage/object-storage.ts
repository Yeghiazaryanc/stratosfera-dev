import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export interface PresignUploadInput {
  key: string;
  contentType: string;
  /** Hard ceiling (bytes). S3 signs it as the exact Content-Length; local FS enforces it while streaming. */
  maxBytes: number;
  expiresInSec: number;
}

export interface PresignedUploadTarget {
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface ObjectHead {
  exists: true;
  sizeBytes: number;
  contentType: string | null;
}

/**
 * Pluggable blob storage for knowledge files. Keys are always server-generated
 * (see `buildKnowledgeKey`) — client file names never reach a storage path.
 */
export interface ObjectStorage {
  readonly kind: 's3' | 'local';
  createPresignedUpload(input: PresignUploadInput): Promise<PresignedUploadTarget>;
  putObject(input: { key: string; contentType: string; body: Buffer }): Promise<void>;
  /** `null` when the object does not exist. */
  headObject(key: string): Promise<ObjectHead | null>;
  /** Reads the whole object, aborting as soon as more than `maxBytes` arrive. */
  getObjectBuffer(key: string, maxBytes: number): Promise<Buffer>;
  /** Idempotent: deleting a missing object succeeds. */
  deleteObject(key: string): Promise<void>;
}

export class ObjectNotFoundError extends Error {
  constructor() {
    super('Object not found');
    this.name = 'ObjectNotFoundError';
  }
}

export class ObjectTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Object exceeds ${String(maxBytes)} bytes`);
    this.name = 'ObjectTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export const StorageExtSchema = z.enum(['pdf', 'docx', 'txt', 'md', 'csv', 'xlsx']);
export type StorageExt = z.infer<typeof StorageExtSchema>;

/** `tenants/{tenantId}/knowledge/{sourceId}/{uuid}.{ext}` — never derived from client input. */
export function buildKnowledgeKey(tenantId: string, sourceId: string, ext: StorageExt): string {
  const ids = z.object({ tenantId: z.uuid(), sourceId: z.uuid() }).parse({ tenantId, sourceId });
  return `tenants/${ids.tenantId}/knowledge/${ids.sourceId}/${randomUUID()}.${ext}`;
}

/** Extension of a server-generated key (`null` if it is not one we issue). */
export function storageKeyExt(key: string): StorageExt | null {
  const dot = key.lastIndexOf('.');
  const parsed = StorageExtSchema.safeParse(dot === -1 ? '' : key.slice(dot + 1));
  return parsed.success ? parsed.data : null;
}

/** Collects a byte stream into one Buffer, throwing once `maxBytes` is exceeded. */
export async function readBounded(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new ObjectTooLargeError(maxBytes);
    parts.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }
  return Buffer.concat(parts, total);
}
