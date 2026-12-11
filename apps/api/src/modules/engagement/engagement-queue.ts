import {
  ENGAGEMENT_QUEUE,
  type EngagementJobPayload,
  EngagementJobPayloadSchema,
  REVIEW_BOOSTER_DELAY_MS,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const ENGAGEMENT_JOB_NAME = 'engagement';

/** Deterministic ids (BullMQ forbids ':' in custom ids): cancel / reschedule always find them. */
export function followUpJobId(conversationId: string): string {
  return `followup-${conversationId}`;
}

export function reviewJobId(bookingId: string): string {
  return `review-${bookingId}`;
}

export interface FollowUpTarget {
  tenantId: string;
  conversationId: string;
  triggerMessageId: string;
  triggerAt: Date;
  delayMinutes: number;
}

export interface ReviewTarget {
  tenantId: string;
  bookingId: string;
  endAt: Date;
}

/** Producer side of Smart Follow-Up and Review Booster. */
export interface EngagementScheduler {
  /** Replaces any pending follow-up of the conversation (latest inquiry wins). */
  scheduleFollowUp(target: FollowUpTarget, correlationId: string): Promise<void>;
  cancelFollowUp(conversationId: string): Promise<void>;
  /** Replaces any pending review check of the booking; `false` when `endAt + 2h` already passed. */
  scheduleReview(target: ReviewTarget, correlationId: string): Promise<boolean>;
  cancelReview(bookingId: string): Promise<void>;
  close(): Promise<void>;
}

/** Pure: review delay (`endAt + 2h - now`), or `null` when it is already in the past. */
export function reviewDelayMs(endAt: Date, nowMs: number): number | null {
  const delay = endAt.getTime() + REVIEW_BOOSTER_DELAY_MS - nowMs;
  return delay > 0 ? delay : null;
}

const JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 86_400, count: 1_000 },
  removeOnFail: { age: 7 * 86_400, count: 1_000 },
} as const;

export function createEngagementScheduler(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
  now?: () => number;
}): EngagementScheduler {
  const now = options.now ?? Date.now;
  const queue = new Queue<EngagementJobPayload>(ENGAGEMENT_QUEUE, {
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
    async scheduleFollowUp(target, correlationId) {
      const jobId = followUpJobId(target.conversationId);
      await queue.remove(jobId);
      const payload = EngagementJobPayloadSchema.parse({
        kind: 'follow_up',
        tenantId: target.tenantId,
        conversationId: target.conversationId,
        triggerMessageId: target.triggerMessageId,
        triggerAt: target.triggerAt.toISOString(),
        correlationId,
      });
      await queue.add(ENGAGEMENT_JOB_NAME, payload, {
        ...JOB_OPTIONS,
        jobId,
        delay: target.delayMinutes * 60_000,
      });
    },
    async cancelFollowUp(conversationId) {
      await queue.remove(followUpJobId(conversationId));
    },
    async scheduleReview(target, correlationId) {
      const jobId = reviewJobId(target.bookingId);
      await queue.remove(jobId);
      const delay = reviewDelayMs(target.endAt, now());
      if (delay === null) return false;
      const payload = EngagementJobPayloadSchema.parse({
        kind: 'review',
        tenantId: target.tenantId,
        bookingId: target.bookingId,
        endAt: target.endAt.toISOString(),
        correlationId,
      });
      await queue.add(ENGAGEMENT_JOB_NAME, payload, { ...JOB_OPTIONS, jobId, delay });
      return true;
    },
    async cancelReview(bookingId) {
      await queue.remove(reviewJobId(bookingId));
    },
    async close() {
      await queue.close();
    },
  };
}
