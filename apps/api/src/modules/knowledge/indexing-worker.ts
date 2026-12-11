import { createHash, randomUUID } from 'node:crypto';
import { Prisma, withTenantContext } from '@stratosfera/db';
import {
  FILE_KIND_BY_EXT,
  type IndexingJobPayload,
  IndexingJobPayloadSchema,
  KNOWLEDGE_EMBEDDING_DIMENSIONS,
  KNOWLEDGE_INDEXING_QUEUE,
  KNOWLEDGE_MAX_UPLOAD_BYTES,
  type KnowledgeFileKind,
  toPgVectorLiteral,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { FAIL_FAST_REDIS_OPTIONS, closeRedis } from '../../lib/redis';
import {
  ObjectNotFoundError,
  type ObjectStorage,
  ObjectTooLargeError,
  storageKeyExt,
} from '../../lib/storage/object-storage';
import { EMBEDDING_TIMEOUT_MS, type EmbeddingProvider } from '../ai/embedding-provider';
import { LlmProviderError } from '../ai/llm-provider';
import { type ChunkOptions, chunkText, estimateChunkTokens } from './chunker';
import { extractDocumentText } from './extractors';
import { assertFileSignature } from './file-validator';
import {
  createDeadLetterQueue,
  type DeadLetterQueue,
  INDEXING_MAX_ATTEMPTS,
} from './indexing-queue';
import { KnowledgeIndexingError } from './indexing-errors';

/** Rows per INSERT statement in TX2 (keeps each vector statement small). */
export const CHUNK_INSERT_BATCH_SIZE = 50;

export interface IndexingProcessorDeps {
  storage: ObjectStorage;
  embeddingProvider: EmbeddingProvider;
  logger: Logger;
  embeddingTimeoutMs?: number;
  chunkOptions?: ChunkOptions;
}

export type IndexingOutcome =
  | { status: 'ready'; chunkCount: number; contentHash: string }
  | { status: 'skipped'; reason: 'source_deleted' };

interface PreparedSource {
  storageKey: string;
  kind: KnowledgeFileKind;
}

/** TX1: claim the source (status → INDEXING). `null` when it was deleted meanwhile. */
async function claimSource(payload: IndexingJobPayload): Promise<PreparedSource | null> {
  return withTenantContext(payload.tenantId, async (tx) => {
    const source = await tx.knowledgeSource.findFirst({
      where: { id: payload.sourceId },
      select: { id: true, type: true, storageKey: true },
    });
    if (source === null) return null;
    if (source.type === 'URL') throw new KnowledgeIndexingError('UNSUPPORTED_TYPE');
    if (source.storageKey === null) throw new KnowledgeIndexingError('FILE_MISSING');
    const ext = storageKeyExt(source.storageKey);
    const kind = ext === null ? undefined : FILE_KIND_BY_EXT[ext];
    if (kind === undefined) throw new KnowledgeIndexingError('UNSUPPORTED_TYPE');
    await tx.knowledgeSource.update({
      where: { id: source.id },
      data: { status: 'INDEXING', errorMessage: null },
    });
    return { storageKey: source.storageKey, kind };
  });
}

async function download(storage: ObjectStorage, key: string): Promise<Buffer> {
  try {
    return await storage.getObjectBuffer(key, KNOWLEDGE_MAX_UPLOAD_BYTES);
  } catch (err: unknown) {
    if (err instanceof ObjectNotFoundError) {
      throw new KnowledgeIndexingError('FILE_MISSING', { cause: err });
    }
    if (err instanceof ObjectTooLargeError) {
      throw new KnowledgeIndexingError('FILE_TOO_LARGE', { cause: err });
    }
    // Storage outage / network: worth retrying.
    throw new KnowledgeIndexingError('INTERNAL', { retryable: true, cause: err });
  }
}

async function embedChunks(
  provider: EmbeddingProvider,
  chunks: readonly string[],
  timeoutMs: number,
): Promise<number[][]> {
  let embeddings: number[][];
  try {
    ({ embeddings } = await provider.embed(chunks, AbortSignal.timeout(timeoutMs)));
  } catch (err: unknown) {
    throw new KnowledgeIndexingError('EMBEDDING_FAILED', {
      retryable: !(err instanceof LlmProviderError && err.kind === 'invalid_response'),
      cause: err,
    });
  }
  if (
    embeddings.length !== chunks.length ||
    embeddings.some((e) => e.length !== KNOWLEDGE_EMBEDDING_DIMENSIONS)
  ) {
    throw new KnowledgeIndexingError('EMBEDDING_FAILED', {
      cause: new Error('embedding count/dimension mismatch'),
    });
  }
  return embeddings;
}

/** TX2: replace the source's chunks atomically and mark it READY. */
async function writeChunks(
  payload: IndexingJobPayload,
  chunks: readonly string[],
  embeddings: readonly number[][],
  contentHash: string,
): Promise<boolean> {
  return withTenantContext(payload.tenantId, async (tx) => {
    const exists = await tx.knowledgeSource.findFirst({
      where: { id: payload.sourceId },
      select: { id: true },
    });
    if (exists === null) return false;
    await tx.knowledgeChunk.deleteMany({ where: { sourceId: payload.sourceId } });
    for (let start = 0; start < chunks.length; start += CHUNK_INSERT_BATCH_SIZE) {
      const rows = chunks.slice(start, start + CHUNK_INSERT_BATCH_SIZE).map((content, offset) => {
        const index = start + offset;
        const vector = embeddings[index];
        if (vector === undefined) throw new Error('missing embedding for chunk');
        return Prisma.sql`(${randomUUID()}::uuid, ${payload.tenantId}::uuid, ${payload.sourceId}::uuid, ${index}, ${content}, ${estimateChunkTokens(content)}, ${toPgVectorLiteral(vector)}::vector(1536))`;
      });
      await tx.$executeRaw`
        INSERT INTO knowledge_chunks (id, tenant_id, source_id, chunk_index, content, token_count, embedding)
        VALUES ${Prisma.join(rows)}`;
    }
    await tx.knowledgeSource.update({
      where: { id: payload.sourceId },
      data: { status: 'READY', contentHash, errorMessage: null },
    });
    return true;
  });
}

/**
 * One indexing run. Failure-first discipline: no DB transaction is held open
 * across storage I/O, parsing or the embedding HTTP call.
 */
export async function processIndexingJob(
  deps: IndexingProcessorDeps,
  payload: IndexingJobPayload,
): Promise<IndexingOutcome> {
  const prepared = await claimSource(payload);
  if (prepared === null) return { status: 'skipped', reason: 'source_deleted' };

  const bytes = await download(deps.storage, prepared.storageKey);
  const contentHash = createHash('sha256').update(bytes).digest('hex');
  assertFileSignature(bytes, prepared.kind);
  const text = await extractDocumentText(bytes, prepared.kind);
  const chunks = chunkText(text, deps.chunkOptions);
  if (chunks.length === 0) throw new KnowledgeIndexingError('NO_TEXT');
  const embeddings = await embedChunks(
    deps.embeddingProvider,
    chunks,
    deps.embeddingTimeoutMs ?? EMBEDDING_TIMEOUT_MS,
  );

  const written = await writeChunks(payload, chunks, embeddings, contentHash);
  if (!written) return { status: 'skipped', reason: 'source_deleted' };
  return { status: 'ready', chunkCount: chunks.length, contentHash };
}

function toIndexingError(err: unknown): KnowledgeIndexingError {
  if (err instanceof KnowledgeIndexingError) return err;
  // Unknown (DB outage, bug): retry, then surface a generic message.
  return new KnowledgeIndexingError('INTERNAL', { retryable: true, cause: err });
}

async function markFailed(payload: IndexingJobPayload, message: string): Promise<void> {
  await withTenantContext(payload.tenantId, (tx) =>
    tx.knowledgeSource.updateMany({
      where: { id: payload.sourceId },
      data: { status: 'FAILED', errorMessage: message },
    }),
  );
}

export interface KnowledgeIndexingWorkerDeps extends IndexingProcessorDeps {
  /** ioredis connection with `maxRetriesPerRequest: null`. */
  connection: Redis;
  /**
   * Fail-fast connection for DLQ writes. Defaults to a fail-fast duplicate of
   * `connection`: the worker connection retries forever, so a DLQ add on it
   * would freeze the concurrency slot during a Redis outage.
   */
  dlqConnection?: Redis;
  prefix: string;
  concurrency?: number;
  now?: () => Date;
}

export interface KnowledgeIndexingWorker {
  worker: Worker<IndexingJobPayload, IndexingOutcome>;
  close(): Promise<void>;
}

/** Real BullMQ worker; also used in-process by integration tests. */
export function createKnowledgeIndexingWorker(
  deps: KnowledgeIndexingWorkerDeps,
): KnowledgeIndexingWorker {
  const now = deps.now ?? (() => new Date());
  const ownedDlqConnection =
    deps.dlqConnection === undefined ? deps.connection.duplicate(FAIL_FAST_REDIS_OPTIONS) : null;
  ownedDlqConnection?.on('error', (err: Error) => {
    deps.logger.warn(
      { err: { name: err.name, message: err.message }, role: 'dlq' },
      'bullmq redis error',
    );
  });
  const dlq: DeadLetterQueue = createDeadLetterQueue({
    connection: deps.dlqConnection ?? ownedDlqConnection ?? deps.connection,
    prefix: deps.prefix,
    logger: deps.logger,
  });

  const processor = async (job: Job<unknown, IndexingOutcome>): Promise<IndexingOutcome> => {
    const parsed = IndexingJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error(
        { jobId: job.id, queue: KNOWLEDGE_INDEXING_QUEUE },
        'invalid indexing job payload',
      );
      throw new UnrecoverableError('Invalid job payload');
    }
    const payload = parsed.data;
    const log = deps.logger.child({
      correlationId: payload.correlationId,
      tenantId: payload.tenantId,
      sourceId: payload.sourceId,
      jobId: job.id,
      attempt: job.attemptsMade + 1,
    });
    const started = performance.now();
    try {
      const outcome = await processIndexingJob(deps, payload);
      log.info(
        { outcome: outcome.status, durationMs: Math.round(performance.now() - started) },
        'knowledge source indexed',
      );
      return outcome;
    } catch (err: unknown) {
      const failure = toIndexingError(err);
      const maxAttempts = job.opts.attempts ?? INDEXING_MAX_ATTEMPTS;
      const isFinal = !failure.retryable || job.attemptsMade + 1 >= maxAttempts;
      log[isFinal ? 'error' : 'warn'](
        { err: failure.cause ?? failure, code: failure.code, final: isFinal },
        'knowledge indexing attempt failed',
      );
      if (!isFinal) throw failure;

      // Independent best-effort records: neither may mask the primary failure or block the other.
      try {
        await markFailed(payload, failure.userMessage);
      } catch (secondary: unknown) {
        log.error({ err: secondary }, 'failed to mark knowledge source FAILED');
      }
      try {
        // Bounded by the fail-fast DLQ connection (no offline queue, commandTimeout).
        await dlq.add({
          tenantId: payload.tenantId,
          sourceId: payload.sourceId,
          correlationId: payload.correlationId,
          errorCode: failure.code,
          attemptsMade: job.attemptsMade + 1,
          failedAt: now().toISOString(),
          originalJobId: job.id ?? null,
        });
      } catch (secondary: unknown) {
        // BullMQ still records the job as failed; the DLQ is inspection-only.
        log.error({ err: secondary }, 'failed to add indexing failure to dead-letter queue');
      }
      throw new UnrecoverableError(failure.userMessage);
    }
  };

  const worker = new Worker<IndexingJobPayload, IndexingOutcome>(
    KNOWLEDGE_INDEXING_QUEUE,
    processor,
    {
      connection: deps.connection,
      prefix: deps.prefix,
      concurrency: deps.concurrency ?? 2,
    },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'knowledge indexing worker error');
  });

  return {
    worker,
    async close() {
      await worker.close();
      await dlq.close();
      if (ownedDlqConnection !== null) await closeRedis(ownedDlqConnection);
    },
  };
}
