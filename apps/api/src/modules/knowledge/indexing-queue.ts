import {
  type IndexingJobPayload,
  IndexingJobPayloadSchema,
  KNOWLEDGE_INDEXING_DLQ,
  KNOWLEDGE_INDEXING_QUEUE,
} from '@stratosfera/shared';
import { type JobsOptions, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const INDEXING_JOB_NAME = 'index-source';
export const INDEXING_MAX_ATTEMPTS = 3;

export function indexingJobOptions(
  sourceId: string,
  nowMs: number,
  generation?: number,
): JobsOptions {
  const gen = generation === undefined ? '' : `-g${String(generation)}`;
  return {
    jobId: `index-${sourceId}${gen}-${String(nowMs)}`,
    // At most one queued/active run per source (per document generation); a
    // re-enqueue while one is in flight is a no-op (the dedup key clears when
    // the job completes or fails). A newer document edit gets its own key, so
    // it is never swallowed by an older in-flight run — which then skips as stale.
    deduplication: { id: `source-${sourceId}${gen}` },
    attempts: INDEXING_MAX_ATTEMPTS,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: 3_600, count: 500 },
    removeOnFail: { age: 86_400, count: 500 },
  };
}

/** Producer side of the indexing pipeline (used by the HTTP API). */
export interface IndexingQueue {
  enqueue(payload: IndexingJobPayload): Promise<void>;
  close(): Promise<void>;
}

export interface BullQueueOptions {
  connection: Redis;
  prefix: string;
  logger: Logger;
  now?: () => number;
}

/** Queue 'error' events must have a listener, or EventEmitter throws and crashes the process. */
function logQueueErrors(queue: Queue, logger: Logger): void {
  queue.on('error', (err: Error) => {
    logger.warn(
      { err: { name: err.name, message: err.message }, queue: queue.name },
      'bullmq queue error',
    );
  });
}

export function createIndexingQueue(options: BullQueueOptions): IndexingQueue {
  const now = options.now ?? Date.now;
  const queue = new Queue<IndexingJobPayload>(KNOWLEDGE_INDEXING_QUEUE, {
    connection: options.connection,
    prefix: options.prefix,
  });
  logQueueErrors(queue, options.logger);
  return {
    async enqueue(payload) {
      const data = IndexingJobPayloadSchema.parse(payload);
      await queue.add(
        INDEXING_JOB_NAME,
        data,
        indexingJobOptions(data.sourceId, now(), data.generation),
      );
    },
    async close() {
      await queue.close();
    },
  };
}

export interface DeadLetterEntry {
  tenantId: string;
  sourceId: string;
  correlationId: string;
  errorCode: string;
  attemptsMade: number;
  failedAt: string;
  originalJobId: string | null;
}

export interface DeadLetterQueue {
  add(entry: DeadLetterEntry): Promise<void>;
  close(): Promise<void>;
}

/** `knowledge-indexing-dlq`: inspection-only queue of permanently failed runs (never processed). */
export function createDeadLetterQueue(options: BullQueueOptions): DeadLetterQueue {
  const queue = new Queue<DeadLetterEntry>(KNOWLEDGE_INDEXING_DLQ, {
    connection: options.connection,
    prefix: options.prefix,
  });
  logQueueErrors(queue, options.logger);
  return {
    async add(entry) {
      await queue.add('dead-letter', entry, {
        jobId: `dlq-${entry.sourceId}-${String(Date.parse(entry.failedAt))}`,
        removeOnComplete: { age: 7 * 86_400, count: 1_000 },
        removeOnFail: { age: 7 * 86_400, count: 1_000 },
      });
    },
    async close() {
      await queue.close();
    },
  };
}
