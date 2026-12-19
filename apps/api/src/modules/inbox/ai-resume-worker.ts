import { withTenantContext } from '@stratosfera/db';
import {
  AI_RESUME_QUEUE,
  type AiResumeJobPayload,
  AiResumeJobPayloadSchema,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { writeAudit } from '../shared/audit';
import { resumeExpiredPause } from './ai-resume-queue';
import type { InboxEventPublisher } from './inbox-events';

export type AiResumeOutcome = { status: 'resumed' } | { status: 'skipped' };

/**
 * Auto-resume of a timed pause. Never schedules an AI turn: messages received
 * during the pause stay human-handled; the AI answers the next new message.
 */
export async function processAiResumeJob(
  payload: AiResumeJobPayload,
  deps: { publisher: InboxEventPublisher },
): Promise<AiResumeOutcome> {
  const { tenantId, conversationId, correlationId } = payload;
  const resumed = await withTenantContext(tenantId, async (tx) => {
    const ok = await resumeExpiredPause(tx, conversationId);
    if (ok) {
      await writeAudit(tx, {
        tenantId,
        actorUserId: null,
        action: 'conversation.resumed.auto',
        resourceType: 'conversation',
        resourceId: conversationId,
        metadata: { trigger: 'timer' },
        correlationId,
      });
    }
    return ok;
  });
  if (!resumed) return { status: 'skipped' };
  await deps.publisher.publish(tenantId, 'conversation.updated', conversationId);
  return { status: 'resumed' };
}

export interface AiResumeWorker {
  worker: Worker<AiResumeJobPayload, AiResumeOutcome>;
  close(): Promise<void>;
}

export function createAiResumeWorker(deps: {
  connection: Redis;
  prefix: string;
  publisher: InboxEventPublisher;
  logger: Logger;
  concurrency?: number;
}): AiResumeWorker {
  const processor = async (job: Job<unknown, AiResumeOutcome>): Promise<AiResumeOutcome> => {
    const parsed = AiResumeJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: AI_RESUME_QUEUE }, 'invalid ai resume job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const outcome = await processAiResumeJob(parsed.data, { publisher: deps.publisher });
    deps.logger.info(
      {
        jobId: job.id,
        tenantId: parsed.data.tenantId,
        conversationId: parsed.data.conversationId,
        correlationId: parsed.data.correlationId,
        outcome: outcome.status,
      },
      'ai resume processed',
    );
    return outcome;
  };
  const worker = new Worker<AiResumeJobPayload, AiResumeOutcome>(AI_RESUME_QUEUE, processor, {
    connection: deps.connection,
    prefix: deps.prefix,
    concurrency: deps.concurrency ?? 5,
  });
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'ai resume worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
