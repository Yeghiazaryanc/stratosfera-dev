import { createHash } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  FILE_KIND_BY_EXT,
  type IndexingJobPayload,
  IndexingJobPayloadSchema,
  KNOWLEDGE_EMBEDDING_DIMENSIONS,
  KNOWLEDGE_INDEXING_QUEUE,
  KNOWLEDGE_MAX_UPLOAD_BYTES,
  type KbDocument,
  KbDocumentSchema,
  type KnowledgeFileKind,
  sanitizeKnowledgeDocument,
} from '@stratosfera/shared';
import { DelayedError, type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PARSE_DEADLINE_MS } from '../../lib/file-parsing/limits';
import { FileParseError, type FileParser } from '../../lib/file-parsing/parser-process';
import { createKeyedGate } from '../../lib/keyed-gate';
import type { Logger } from '../../lib/logger';
import { FAIL_FAST_REDIS_OPTIONS, closeRedis } from '../../lib/redis';
import { stepAsideDelayMs } from '../../lib/step-aside';
import {
  ObjectNotFoundError,
  type ObjectStorage,
  ObjectTooLargeError,
  storageKeyExt,
} from '../../lib/storage/object-storage';
import { safeErrorMessage } from '../../lib/worker-failure';
import { EMBEDDING_TIMEOUT_MS, type EmbeddingProvider } from '../ai/embedding-provider';
import { LlmProviderError } from '../ai/llm-provider';
import { type ChunkOptions, chunkText } from './chunker';
import { insertChunkRows } from './chunk-writer';
import { assertFileSignature } from './file-validator';
import {
  createDeadLetterQueue,
  type DeadLetterQueue,
  INDEXING_MAX_ATTEMPTS,
} from './indexing-queue';
import { KnowledgeIndexingError } from './indexing-errors';

export { CHUNK_INSERT_BATCH_SIZE } from './chunk-writer';

export interface IndexingProcessorDeps {
  storage: ObjectStorage;
  fileParser: FileParser;
  embeddingProvider: EmbeddingProvider;
  logger: Logger;
  embeddingTimeoutMs?: number;
  chunkOptions?: ChunkOptions;
}

export type IndexingOutcome =
  | { status: 'ready'; chunkCount: number; contentHash: string; hiddenLines: number }
  | { status: 'skipped'; reason: 'source_deleted' | 'stale_generation' };

type PreparedSource =
  | { kind: 'file'; storageKey: string; fileKind: KnowledgeFileKind; generation: number }
  | { kind: 'document'; document: KbDocument; generation: number };

type Claim = PreparedSource | { kind: 'skip'; reason: 'source_deleted' | 'stale_generation' };

/**
 * TX1: claim the source. A source that is already READY keeps serving its
 * current chunks while it is re-indexed (zero-downtime RAG); only a source
 * without live chunks moves to INDEXING.
 */
async function claimSource(payload: IndexingJobPayload): Promise<Claim> {
  return withTenantContext(payload.tenantId, async (tx) => {
    const source = await tx.knowledgeSource.findFirst({
      where: { id: payload.sourceId },
      select: { id: true, status: true, storageKey: true, document: true, indexGeneration: true },
    });
    if (source === null) return { kind: 'skip', reason: 'source_deleted' };
    const generation = payload.generation ?? source.indexGeneration;
    // A newer edit has its own job queued: let that one do the swap.
    if (generation !== source.indexGeneration) return { kind: 'skip', reason: 'stale_generation' };

    let prepared: PreparedSource;
    if (source.document !== null) {
      const parsed = KbDocumentSchema.safeParse(source.document);
      if (!parsed.success) throw new KnowledgeIndexingError('EXTRACTION_FAILED');
      prepared = { kind: 'document', document: parsed.data, generation };
    } else {
      // URL sources are indexed from the server-stored text snapshot taken at import time.
      if (source.storageKey === null) throw new KnowledgeIndexingError('FILE_MISSING');
      const ext = storageKeyExt(source.storageKey);
      const fileKind = ext === null ? undefined : FILE_KIND_BY_EXT[ext];
      if (fileKind === undefined) throw new KnowledgeIndexingError('UNSUPPORTED_TYPE');
      prepared = { kind: 'file', storageKey: source.storageKey, fileKind, generation };
    }
    if (source.status !== 'READY') {
      await tx.knowledgeSource.update({
        where: { id: source.id },
        data: { status: 'INDEXING', errorMessage: null },
      });
    }
    return prepared;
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
  if (chunks.length === 0) return [];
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

interface IndexedContent {
  chunks: readonly string[];
  embeddings: readonly number[][];
  contentHash: string;
  hiddenLines: number;
  generation: number;
}

/**
 * TX2: atomically swap the source's chunks and mark it READY — only if no
 * newer edit bumped `index_generation` meanwhile. The guarded UPDATE runs
 * first, so it also holds the row lock for the rest of the swap.
 */
async function writeChunks(
  payload: IndexingJobPayload,
  content: IndexedContent,
): Promise<'written' | 'source_deleted' | 'stale_generation'> {
  return withTenantContext(payload.tenantId, async (tx) => {
    const { count } = await tx.knowledgeSource.updateMany({
      where: { id: payload.sourceId, indexGeneration: content.generation },
      data: {
        status: 'READY',
        contentHash: content.contentHash,
        errorMessage: null,
        indexedGeneration: content.generation,
        hiddenLineCount: content.hiddenLines,
      },
    });
    if (count === 0) {
      const exists = await tx.knowledgeSource.findFirst({
        where: { id: payload.sourceId },
        select: { id: true },
      });
      return exists === null ? 'source_deleted' : 'stale_generation';
    }
    await tx.knowledgeChunk.deleteMany({ where: { sourceId: payload.sourceId } });
    if (content.chunks.length > 0) {
      await insertChunkRows(tx, {
        tenantId: payload.tenantId,
        sourceId: payload.sourceId,
        chunks: content.chunks,
        embeddings: content.embeddings,
      });
    }
    return 'written';
  });
}

function fromParseError(err: FileParseError): KnowledgeIndexingError {
  // Shutdown or no free process: nothing wrong with the file.
  if (err.transient) return new KnowledgeIndexingError('INTERNAL', { retryable: true, cause: err });
  switch (err.code) {
    case 'TYPE_MISMATCH':
      return new KnowledgeIndexingError('FILE_TYPE_MISMATCH', { cause: err });
    case 'EMPTY':
      return new KnowledgeIndexingError('NO_TEXT', { cause: err });
    case 'TOO_MANY_ROWS':
      return new KnowledgeIndexingError('TOO_MANY_ROWS', { cause: err });
    case 'INVALID_FILE':
      return new KnowledgeIndexingError('EXTRACTION_FAILED', { cause: err });
    default:
      // Permanent: a file that hung or crashed the parser would do it again.
      return new KnowledgeIndexingError('FILE_TOO_COMPLEX', { cause: err });
  }
}

/** Source → the exact sanitized text the AI may read (+ hidden line count). */
async function sanitizedText(
  deps: IndexingProcessorDeps,
  prepared: PreparedSource,
  correlationId: string,
): Promise<{ text: string; hiddenLines: number }> {
  if (prepared.kind === 'document') {
    const rendered = sanitizeKnowledgeDocument(prepared.document);
    return { text: rendered.text, hiddenLines: rendered.hiddenCount };
  }
  const bytes = await download(deps.storage, prepared.storageKey);
  assertFileSignature(bytes, prepared.fileKind);
  try {
    // Extraction and sanitizing both run in the parser process.
    const { text, hiddenLines } = await deps.fileParser.parse(
      { task: 'knowledge', kind: prepared.fileKind, bytes },
      {
        deadlineMs:
          prepared.fileKind === 'pdf' ? PARSE_DEADLINE_MS.pdf : PARSE_DEADLINE_MS.document,
        correlationId,
      },
    );
    return { text, hiddenLines };
  } catch (err: unknown) {
    throw err instanceof FileParseError ? fromParseError(err) : err;
  }
}

/**
 * One indexing run. Failure-first discipline: no DB transaction is held open
 * across storage I/O, parsing or the embedding HTTP call. Every source type
 * passes through the KB sanitizer; a source whose sanitized text is empty
 * (only unfilled placeholders) becomes READY with zero chunks.
 */
export async function processIndexingJob(
  deps: IndexingProcessorDeps,
  payload: IndexingJobPayload,
): Promise<IndexingOutcome> {
  const prepared = await claimSource(payload);
  if (prepared.kind === 'skip') return { status: 'skipped', reason: prepared.reason };

  const { text, hiddenLines } = await sanitizedText(deps, prepared, payload.correlationId);
  const chunks = text === '' ? [] : chunkText(text, deps.chunkOptions);
  const embeddings = await embedChunks(
    deps.embeddingProvider,
    chunks,
    deps.embeddingTimeoutMs ?? EMBEDDING_TIMEOUT_MS,
  );
  const contentHash = createHash('sha256').update(text).digest('hex');

  const written = await writeChunks(payload, {
    chunks,
    embeddings,
    contentHash,
    hiddenLines,
    generation: prepared.generation,
  });
  if (written !== 'written') return { status: 'skipped', reason: written };
  return { status: 'ready', chunkCount: chunks.length, contentHash, hiddenLines };
}

function toIndexingError(err: unknown): KnowledgeIndexingError {
  if (err instanceof KnowledgeIndexingError) return err;
  // Unknown (DB outage, bug): retry, then surface a generic message.
  return new KnowledgeIndexingError('INTERNAL', { retryable: true, cause: err });
}

/**
 * A source still serving chunks from a previous generation stays READY (its
 * last good index keeps answering) and only records the error; anything
 * else becomes FAILED. Stale jobs never touch the row.
 */
async function markFailed(payload: IndexingJobPayload, message: string): Promise<void> {
  await withTenantContext(payload.tenantId, async (tx) => {
    const current = payload.generation === undefined ? {} : { indexGeneration: payload.generation };
    await tx.knowledgeSource.updateMany({
      where: { id: payload.sourceId, status: 'READY', ...current },
      data: { errorMessage: message },
    });
    await tx.knowledgeSource.updateMany({
      where: { id: payload.sourceId, status: { not: 'READY' }, ...current },
      data: { status: 'FAILED', errorMessage: message },
    });
  });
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
  /** Base wait of a job whose tenant already has one running (tests shorten it). */
  stepAsideDelayMs?: number;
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

  // One running job per tenant: a long queue of one workspace never holds both slots.
  const tenantGate = createKeyedGate({ perKey: 1 });

  const processor = async (
    job: Job<unknown, IndexingOutcome>,
    token?: string,
  ): Promise<IndexingOutcome> => {
    const parsed = IndexingJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error(
        { jobId: job.id, queue: KNOWLEDGE_INDEXING_QUEUE },
        'invalid indexing job payload',
      );
      throw new UnrecoverableError('Invalid job payload');
    }
    const release = tenantGate.tryAcquire(parsed.data.tenantId);
    if (release === null) {
      // Costs no attempt, and the freed slot takes the next tenant's job.
      await job.moveToDelayed(Date.now() + stepAsideDelayMs(deps.stepAsideDelayMs), token);
      throw new DelayedError();
    }
    try {
      return await runJob(job, parsed.data);
    } finally {
      release();
    }
  };

  const runJob = async (
    job: Job<unknown, IndexingOutcome>,
    payload: IndexingJobPayload,
  ): Promise<IndexingOutcome> => {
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
      const cause = failure.cause instanceof Error ? failure.cause : failure;
      const maxAttempts = job.opts.attempts ?? INDEXING_MAX_ATTEMPTS;
      const isFinal = !failure.retryable || job.attemptsMade + 1 >= maxAttempts;
      // Diagnostics only: the shared worker failure handler raises the alert.
      log.warn(
        {
          // Parser and database messages can quote the customer's document.
          err: { name: cause.name, message: safeErrorMessage(cause) },
          code: failure.code,
          final: isFinal,
        },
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
