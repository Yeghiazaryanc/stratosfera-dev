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

/** Deterministic, `:`-free id: one job per (conversation, generation). */
export function aiReplyJobId(conversationId: string, generation: number): string {
  return `deb-${conversationId}-${String(generation)}`;
}

/** Producer side of `ai-reply-debounce`. */
export interface AiReplyScheduler {
  schedule(payload: DebounceJobPayload, delayMs: number): Promise<void>;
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
    async schedule(payload, delayMs) {
      const data = DebounceJobPayloadSchema.parse(payload);
      await queue.add(AI_REPLY_JOB_NAME, data, {
        jobId: aiReplyJobId(data.conversationId, data.generation),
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
