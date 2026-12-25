import { randomUUID } from 'node:crypto';
import { type DueAiTurn, listDueAiTurns, withTenantContext } from '@stratosfera/db';
import {
  AI_TURN_SWEEP_INTERVAL_MS,
  AI_TURN_SWEEP_JOB,
  AI_TURN_SWEEP_QUEUE,
  type AiTurnSweepPayload,
  AiTurnSweepPayloadSchema,
} from '@stratosfera/shared';
import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { InboxEventPublisher } from '../inbox/inbox-events';
import type { AiReplyScheduler } from './ai-reply-queue';
import {
  cancelReadyTurns,
  findOpenTurnsBefore,
  findTurn,
  settleGeneration,
  transitionTurn,
} from './ai-turn-store';
import { AMBIGUOUS_SEND_ALERT, PROVIDER_FAILURE_NOTE } from './debounce-worker';

/** Re-enqueues before staff are asked to answer: 1, 2, 4, 8, 16, 32 min apart (about an hour). */
export const AI_TURN_MAX_SWEEPS = 6;
const SWEEP_BACKOFF_BASE_SEC = 60;
const SWEEP_BATCH_SIZE = 100;
/** Stable log field for alerting: a customer never got the AI's answer. */
export const TURN_ABANDONED_ALERT = 'ai_turn_abandoned';
/** Staff-only thread note. */
export const UNCONFIRMED_BOOKING_NOTE =
  'A booking was changed, but the confirmation could not be delivered. Please contact the customer.';
/** Staff-only thread note: at least one manager never got the handoff email. */
export const ALERT_LOST_NOTE =
  'This conversation was handed over to staff, but the email alert could not be delivered. Please follow up with the customer.';

export interface AiTurnSweepDeps {
  aiReplies: Pick<AiReplyScheduler, 'schedule'>;
  publisher: InboxEventPublisher;
  logger: Logger;
  /** Test seam; production discovers through `list_due_ai_turns`. */
  listDue?: (limit: number) => Promise<DueAiTurn[]>;
}

export interface AiTurnSweepOutcome {
  due: number;
  enqueued: number;
  abandoned: number;
  failed: number;
}

type SweepClaim =
  | { kind: 'enqueue'; generation: number; sweep: number; correlationId: string }
  | { kind: 'abandoned'; generation: number; ambiguous: number[]; alertLost: boolean };

const ClaimRowSchema = z.object({ generation: z.number().int(), sweeps: z.number().int() });

/**
 * Claims one due turn inside its own tenant context. `SKIP LOCKED` + the
 * re-check make concurrent sweepers (and a worker that just took the lease)
 * harmless; the next due time is stored before anything is enqueued.
 */
async function claimDueTurn(due: DueAiTurn): Promise<SweepClaim | null> {
  const { tenantId, conversationId } = due;
  return withTenantContext(tenantId, async (tx): Promise<SweepClaim | null> => {
    const rows = await tx.$queryRaw<unknown[]>`
      SELECT ai_pending_generation AS "generation", ai_pending_sweeps AS "sweeps"
        FROM conversations
       WHERE id = ${conversationId}::uuid
         AND ai_pending_generation IS NOT NULL
         AND ai_pending_due_at <= now()
         AND (ai_lease_expires_at IS NULL OR ai_lease_expires_at <= now())
         FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return null;
    const { generation, sweeps } = ClaimRowSchema.parse(rows[0]);
    const trigger = await tx.message.findFirst({
      where: { conversationId, aiGeneration: generation },
      select: { correlationId: true },
    });
    const correlationId = trigger?.correlationId ?? `ai-sweep-${randomUUID()}`;

    if (sweeps >= AI_TURN_MAX_SWEEPS) {
      const turn = await findTurn(tx, conversationId, generation);
      const ambiguous: number[] = [];
      let unconfirmedBooking = false;
      for (const open of await findOpenTurnsBefore(tx, conversationId, generation + 1)) {
        if (open.status === 'SEND_ATTEMPTED') {
          await transitionTurn(tx, conversationId, open, ['SEND_ATTEMPTED'], 'AMBIGUOUS');
          ambiguous.push(open.generation);
        } else if (open.kind === 'booking') {
          // The booking did change: staff must see the confirmation nobody received.
          await transitionTurn(tx, conversationId, open, ['READY'], 'FAILED');
          unconfirmedBooking = true;
        }
      }
      await cancelReadyTurns(tx, conversationId, { before: generation + 1 });
      await settleGeneration(tx, conversationId, generation);
      // The customer has, or may have, this reply: "not generated" would be wrong.
      const maybeDelivered =
        turn?.status === 'SENT' ||
        turn?.status === 'SEND_ATTEMPTED' ||
        turn?.status === 'AMBIGUOUS';
      // Nobody retries the handoff email after this: the thread is the last place to say so.
      const alertLost = turn?.kind === 'escalation' && turn.managerAlertSentAt === null;
      const notes: string[] = [];
      if (unconfirmedBooking) notes.push(UNCONFIRMED_BOOKING_NOTE);
      else if (!maybeDelivered) notes.push(PROVIDER_FAILURE_NOTE);
      if (alertLost) notes.push(ALERT_LOST_NOTE);
      for (const body of notes) {
        const note = await tx.message.create({
          data: {
            tenantId,
            conversationId,
            senderType: 'SYSTEM',
            body,
            correlationId,
            deliveryStatus: 'FAILED',
          },
          select: { createdAt: true },
        });
        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: note.createdAt },
        });
      }
      return { kind: 'abandoned', generation, ambiguous, alertLost };
    }

    const backoffSec = SWEEP_BACKOFF_BASE_SEC * 2 ** sweeps;
    await tx.$executeRaw`
      UPDATE conversations
         SET ai_pending_sweeps = ai_pending_sweeps + 1,
             ai_pending_due_at = now() + make_interval(secs => ${backoffSec}::int)
       WHERE id = ${conversationId}::uuid`;
    return { kind: 'enqueue', generation, sweep: sweeps + 1, correlationId };
  });
}

/** One tick: re-enqueues AI turns whose job was lost or whose retries ran out. */
export async function processAiTurnSweep(deps: AiTurnSweepDeps): Promise<AiTurnSweepOutcome> {
  const { logger } = deps;
  const dueTurns = await (deps.listDue ?? listDueAiTurns)(SWEEP_BATCH_SIZE);
  const outcome: AiTurnSweepOutcome = {
    due: dueTurns.length,
    enqueued: 0,
    abandoned: 0,
    failed: 0,
  };
  for (const due of dueTurns) {
    const { tenantId, conversationId } = due;
    try {
      const claim = await claimDueTurn(due);
      if (claim === null) continue;
      if (claim.kind === 'abandoned') {
        outcome.abandoned += 1;
        logger.error(
          {
            alert: TURN_ABANDONED_ALERT,
            tenantId,
            conversationId,
            generation: claim.generation,
            alertLost: claim.alertLost,
          },
          'ai turn abandoned after repeated sweeps',
        );
        for (const generation of claim.ambiguous) {
          logger.error(
            { alert: AMBIGUOUS_SEND_ALERT, tenantId, conversationId, generation },
            'ai reply send outcome unknown; not resending',
          );
        }
        await deps.publisher.publish(tenantId, 'message.created', conversationId);
        continue;
      }
      const { generation, sweep, correlationId } = claim;
      await deps.aiReplies.schedule(
        { tenantId, conversationId, generation, correlationId },
        0,
        sweep,
      );
      outcome.enqueued += 1;
      logger.warn(
        { tenantId, conversationId, generation, sweep, correlationId },
        'pending ai turn re-enqueued by the sweeper',
      );
    } catch (err: unknown) {
      // One broken conversation must not block the rest; its backoff is already stored
      // if the claim committed, otherwise the next tick sees it again.
      outcome.failed += 1;
      logger.error({ err, tenantId, conversationId }, 'ai turn sweep failed for a conversation');
    }
  }
  return outcome;
}

export interface AiTurnSweepQueue {
  /** Idempotently registers the repeatable tick (BullMQ job scheduler). */
  ensureTickScheduler(): Promise<void>;
  close(): Promise<void>;
}

export function createAiTurnSweepQueue(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): AiTurnSweepQueue {
  const queue = new Queue<AiTurnSweepPayload>(AI_TURN_SWEEP_QUEUE, {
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
    async ensureTickScheduler() {
      await queue.upsertJobScheduler(
        AI_TURN_SWEEP_JOB,
        { every: AI_TURN_SWEEP_INTERVAL_MS },
        {
          name: AI_TURN_SWEEP_JOB,
          data: { correlationId: AI_TURN_SWEEP_JOB },
          // No retry: the next tick is 30 s away.
          opts: {
            attempts: 1,
            removeOnComplete: { age: 3_600, count: 100 },
            removeOnFail: { age: 86_400, count: 500 },
          },
        },
      );
    },
    async close() {
      await queue.close();
    },
  };
}

export interface AiTurnSweepWorker {
  worker: Worker<unknown, AiTurnSweepOutcome>;
  close(): Promise<void>;
}

export function createAiTurnSweepWorker(deps: {
  connection: Redis;
  prefix: string;
  sweep: AiTurnSweepDeps;
  logger: Logger;
}): AiTurnSweepWorker {
  const processor = async (job: Job<unknown, AiTurnSweepOutcome>): Promise<AiTurnSweepOutcome> => {
    if (!AiTurnSweepPayloadSchema.safeParse(job.data).success) {
      deps.logger.error({ jobId: job.id, queue: AI_TURN_SWEEP_QUEUE }, 'invalid ai turn sweep job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const outcome = await processAiTurnSweep(deps.sweep);
    if (outcome.due > 0) {
      deps.logger.info({ jobId: job.id, ...outcome }, 'ai turn sweep processed');
    }
    return outcome;
  };
  const worker = new Worker<unknown, AiTurnSweepOutcome>(AI_TURN_SWEEP_QUEUE, processor, {
    connection: deps.connection,
    prefix: deps.prefix,
    concurrency: 1,
  });
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'ai turn sweep worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
