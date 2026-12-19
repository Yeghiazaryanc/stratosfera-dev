import type { Prisma } from '@stratosfera/db';
import {
  AI_RESUME_QUEUE,
  type AiResumeJobPayload,
  AiResumeJobPayloadSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const AI_RESUME_JOB_NAME = 'ai-resume';
/** Fire slightly after the pause end so the conditional `<= now()` check passes. */
export const AI_RESUME_GRACE_MS = 2_000;

/** Deterministic id (BullMQ forbids ':' in custom ids): one pending resume per conversation. */
export function aiResumeJobId(conversationId: string): string {
  return `ai-resume-${conversationId}`;
}

/** Producer side of the timed AI pause. */
export interface AiResumeScheduler {
  /** Schedules (or moves) the resume job to fire at `until`. */
  schedule(payload: AiResumeJobPayload, until: Date): Promise<void>;
  /** Drops a pending resume job (takeover / manual resume). */
  cancel(conversationId: string): Promise<void>;
  close(): Promise<void>;
}

export function createAiResumeScheduler(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
  now?: () => Date;
}): AiResumeScheduler {
  const now = options.now ?? (() => new Date());
  const queue = new Queue<AiResumeJobPayload>(AI_RESUME_QUEUE, {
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
    async schedule(payload, until) {
      const data = AiResumeJobPayloadSchema.parse(payload);
      const jobId = aiResumeJobId(data.conversationId);
      const delay = Math.max(0, until.getTime() - now().getTime()) + AI_RESUME_GRACE_MS;
      const existing = await queue.getJob(jobId);
      if (existing !== undefined) {
        const state = await existing.getState();
        if (state === 'delayed') {
          // Extension: move the pending job (changeDelay is relative to now).
          await existing.changeDelay(delay);
          return;
        }
        // waiting / completed / failed: replace. An active job is left alone; its
        // conditional UPDATE no-ops for a not-yet-expired pause and the lazy inbound
        // check resumes the conversation later.
        if (state === 'active') return;
        await existing.remove();
      }
      await queue.add(AI_RESUME_JOB_NAME, data, {
        jobId,
        delay,
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: { age: 86_400, count: 1_000 },
        removeOnFail: { age: 7 * 86_400, count: 1_000 },
      });
    },
    async cancel(conversationId) {
      const existing = await queue.getJob(aiResumeJobId(conversationId));
      if (existing === undefined) return;
      const state = await existing.getState();
      if (state === 'delayed' || state === 'waiting' || state === 'prioritized') {
        await existing.remove();
      }
    },
    async close() {
      await queue.close();
    },
  };
}

/**
 * Post-commit, best-effort wrappers: the DB row is already the source of truth,
 * so a Redis hiccup or a `changeDelay` state race must never fail the request
 * (a lost job is covered by the lazy inbound fallback).
 */
export async function scheduleAiResumeSafely(
  scheduler: AiResumeScheduler | undefined,
  logger: Logger,
  payload: AiResumeJobPayload,
  until: Date,
): Promise<void> {
  if (scheduler === undefined) return;
  try {
    await scheduler.schedule(payload, until);
  } catch (err: unknown) {
    logger.warn(
      {
        tenantId: payload.tenantId,
        conversationId: payload.conversationId,
        correlationId: payload.correlationId,
        errName: err instanceof Error ? err.name : 'unknown',
        errMessage: err instanceof Error ? err.message : String(err),
      },
      'ai resume schedule failed; lazy inbound fallback will resume the AI',
    );
  }
}

export async function cancelAiResumeSafely(
  scheduler: AiResumeScheduler | undefined,
  logger: Logger,
  context: { tenantId: string; conversationId: string; correlationId: string },
): Promise<void> {
  if (scheduler === undefined) return;
  try {
    await scheduler.cancel(context.conversationId);
  } catch (err: unknown) {
    logger.warn(
      {
        ...context,
        errName: err instanceof Error ? err.name : 'unknown',
        errMessage: err instanceof Error ? err.message : String(err),
      },
      'ai resume cancel failed; the conditional resume UPDATE keeps the handover',
    );
  }
}

/**
 * Race-safe resume of an EXPIRED timed pause (one atomic statement against the
 * DB clock). A takeover or an extension that won the race leaves 0 rows.
 */
export async function resumeExpiredPause(
  tx: Prisma.TransactionClient,
  conversationId: string,
): Promise<boolean> {
  const count = await tx.$executeRaw`
    UPDATE conversations
       SET mode = 'AI', ai_paused_until = NULL, handoff_reason = NULL,
           human_takeover_at = NULL, updated_at = now()
     WHERE id = ${conversationId}::uuid
       AND mode = 'HUMAN'
       AND ai_paused_until IS NOT NULL
       AND ai_paused_until <= now()`;
  return count === 1;
}
