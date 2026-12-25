import {
  AI_REPLY_DEBOUNCE_QUEUE,
  type DebounceJobPayload,
  DebounceJobPayloadSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const AI_REPLY_JOB_NAME = 'ai-reply';
export const AI_REPLY_MAX_ATTEMPTS = 3;

/**
 * Deterministic, `:`-free id: one job per (conversation, generation). The
 * generation comes from Postgres and never repeats. `sweep` > 0 is a re-enqueue:
 * BullMQ ignores an id while the earlier job is retained, so it needs its own.
 */
export function aiReplyJobId(conversationId: string, generation: number, sweep = 0): string {
  const base = `deb-${conversationId}-${String(generation)}`;
  return sweep === 0 ? base : `${base}-s${String(sweep)}`;
}

/** Producer side of `ai-reply-debounce`. */
export interface AiReplyScheduler {
  schedule(payload: DebounceJobPayload, delayMs: number, sweep?: number): Promise<void>;
  close(): Promise<void>;
}

export function createAiReplyScheduler(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): AiReplyScheduler {
  const queue = new Queue<DebounceJobPayload>(AI_REPLY_DEBOUNCE_QUEUE, {
    connection: options.connection,
    prefix: options.prefix,
  });
  queue.on('error', (err: Error) => {
    options.logger.warn(
      { err: { name: err.name, message: err.message }, queue: queue.name },
      'bullmq queue error',
    );
  });
  return {
    async schedule(payload, delayMs, sweep) {
      const data = DebounceJobPayloadSchema.parse(payload);
      await queue.add(AI_REPLY_JOB_NAME, data, {
        jobId: aiReplyJobId(data.conversationId, data.generation, sweep),
        delay: Math.max(0, delayMs),
        attempts: AI_REPLY_MAX_ATTEMPTS,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 3_600, count: 2_000 },
        removeOnFail: { age: 7 * 86_400, count: 2_000 },
      });
    },
    async close() {
      await queue.close();
    },
  };
}
