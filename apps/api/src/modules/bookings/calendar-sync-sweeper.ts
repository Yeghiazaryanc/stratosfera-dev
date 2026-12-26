import { randomUUID } from 'node:crypto';
import { type DueCalendarSync, listDueCalendarSyncs, withTenantContext } from '@stratosfera/db';
import {
  CALENDAR_SYNC_SWEEP_INTERVAL_MS,
  CALENDAR_SYNC_SWEEP_JOB,
  CALENDAR_SYNC_SWEEP_QUEUE,
  type CalendarSyncSweepPayload,
  CalendarSyncSweepPayloadSchema,
} from '@stratosfera/shared';
import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { CalendarSyncScheduler } from './calendar-sync-queue';

/** Re-enqueues before giving up: 5, 10, 20 … 320, 360 min apart (about 16 hours). */
export const CALENDAR_SYNC_MAX_SWEEPS = 8;
const SWEEP_BACKOFF_BASE_MIN = 5;
const SWEEP_BACKOFF_MAX_MIN = 360;
const SWEEP_BATCH_SIZE = 100;
/** Stable log field for alerting: a booking and its Google event no longer match. */
export const CALENDAR_SYNC_ABANDONED_ALERT = 'calendar_sync_abandoned';

/** Minutes until sweep `sweep + 1`, after sweep number `sweep` (1-based). */
export function calendarSweepBackoffMinutes(sweep: number): number {
  return Math.min(SWEEP_BACKOFF_MAX_MIN, SWEEP_BACKOFF_BASE_MIN * 2 ** (sweep - 1));
}

export interface CalendarSyncSweepDeps {
  calendarSync: Pick<CalendarSyncScheduler, 'enqueue'>;
  logger: Logger;
  /** Test seam; production discovers through `list_due_calendar_syncs`. */
  listDue?: (limit: number) => Promise<DueCalendarSync[]>;
}

export interface CalendarSyncSweepOutcome {
  due: number;
  enqueued: number;
  abandoned: number;
  failed: number;
}

type SweepClaim = { kind: 'enqueue'; version: number; sweep: number } | { kind: 'abandoned' };

const ClaimRowSchema = z.object({ version: z.number().int(), sweeps: z.number().int() });

/**
 * Claims one due booking inside its own tenant context. `SKIP LOCKED` + the
 * re-check make concurrent sweepers harmless; the next due time is stored
 * before anything is enqueued.
 */
async function claimDueSync(due: DueCalendarSync): Promise<SweepClaim | null> {
  const { tenantId, bookingId } = due;
  return withTenantContext(tenantId, async (tx): Promise<SweepClaim | null> => {
    const rows = await tx.$queryRaw<unknown[]>`
      SELECT calendar_sync_version AS "version", calendar_sync_sweeps AS "sweeps"
        FROM bookings
       WHERE id = ${bookingId}::uuid
         AND tenant_id = ${tenantId}::uuid
         AND calendar_sync_status = 'PENDING_SYNC'
         AND (calendar_sync_due_at IS NULL OR calendar_sync_due_at <= now())
         FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return null;
    const { version, sweeps } = ClaimRowSchema.parse(rows[0]);
    if (sweeps >= CALENDAR_SYNC_MAX_SWEEPS) {
      await tx.booking.update({
        where: { id: bookingId },
        data: { calendarSyncStatus: 'FAILED', calendarSyncDueAt: null },
      });
      return { kind: 'abandoned' };
    }
    const sweep = sweeps + 1;
    await tx.$executeRaw`
      UPDATE bookings
         SET calendar_sync_sweeps = ${sweep}::int,
             calendar_sync_due_at = now() + make_interval(mins => ${calendarSweepBackoffMinutes(sweep)}::int)
       WHERE id = ${bookingId}::uuid AND tenant_id = ${tenantId}::uuid`;
    return { kind: 'enqueue', version, sweep };
  });
}

/** One tick: re-enqueues calendar syncs whose job was lost or whose retries ran out. */
export async function processCalendarSyncSweep(
  deps: CalendarSyncSweepDeps,
): Promise<CalendarSyncSweepOutcome> {
  const { logger } = deps;
  const dueSyncs = await (deps.listDue ?? listDueCalendarSyncs)(SWEEP_BATCH_SIZE);
  const outcome: CalendarSyncSweepOutcome = {
    due: dueSyncs.length,
    enqueued: 0,
    abandoned: 0,
    failed: 0,
  };
  for (const due of dueSyncs) {
    const { tenantId, bookingId } = due;
    try {
      const claim = await claimDueSync(due);
      if (claim === null) continue;
      if (claim.kind === 'abandoned') {
        outcome.abandoned += 1;
        logger.error(
          { alert: CALENDAR_SYNC_ABANDONED_ALERT, tenantId, bookingId },
          'calendar sync abandoned after repeated sweeps',
        );
        continue;
      }
      const { version, sweep } = claim;
      const correlationId = `cal-sweep-${randomUUID()}`;
      await deps.calendarSync.enqueue({ tenantId, bookingId, correlationId }, { version, sweep });
      outcome.enqueued += 1;
      logger.warn(
        { tenantId, bookingId, version, sweep, correlationId },
        'pending calendar sync re-enqueued by the sweeper',
      );
    } catch (err: unknown) {
      // One broken booking must not block the rest; its backoff is already stored
      // if the claim committed, otherwise the next tick sees it again.
      outcome.failed += 1;
      logger.error({ err, tenantId, bookingId }, 'calendar sync sweep failed for a booking');
    }
  }
  return outcome;
}

export interface CalendarSyncSweepQueue {
  /** Idempotently registers the repeatable tick (BullMQ job scheduler). */
  ensureTickScheduler(): Promise<void>;
  close(): Promise<void>;
}

export function createCalendarSyncSweepQueue(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): CalendarSyncSweepQueue {
  const queue = new Queue<CalendarSyncSweepPayload>(CALENDAR_SYNC_SWEEP_QUEUE, {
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
        CALENDAR_SYNC_SWEEP_JOB,
        { every: CALENDAR_SYNC_SWEEP_INTERVAL_MS },
        {
          name: CALENDAR_SYNC_SWEEP_JOB,
          data: { correlationId: CALENDAR_SYNC_SWEEP_JOB },
          // No retry: the next tick is 5 minutes away.
          opts: {
            attempts: 1,
            removeOnComplete: { age: 86_400, count: 100 },
            removeOnFail: { age: 7 * 86_400, count: 500 },
          },
        },
      );
    },
    async close() {
      await queue.close();
    },
  };
}

export interface CalendarSyncSweepWorker {
  worker: Worker<unknown, CalendarSyncSweepOutcome>;
  close(): Promise<void>;
}

export function createCalendarSyncSweepWorker(deps: {
  connection: Redis;
  prefix: string;
  sweep: CalendarSyncSweepDeps;
  logger: Logger;
}): CalendarSyncSweepWorker {
  const processor = async (
    job: Job<unknown, CalendarSyncSweepOutcome>,
  ): Promise<CalendarSyncSweepOutcome> => {
    if (!CalendarSyncSweepPayloadSchema.safeParse(job.data).success) {
      deps.logger.error(
        { jobId: job.id, queue: CALENDAR_SYNC_SWEEP_QUEUE },
        'invalid calendar sync sweep job',
      );
      throw new UnrecoverableError('Invalid job payload');
    }
    const outcome = await processCalendarSyncSweep(deps.sweep);
    if (outcome.due > 0) {
      deps.logger.info({ jobId: job.id, ...outcome }, 'calendar sync sweep processed');
    }
    return outcome;
  };
  const worker = new Worker<unknown, CalendarSyncSweepOutcome>(
    CALENDAR_SYNC_SWEEP_QUEUE,
    processor,
    { connection: deps.connection, prefix: deps.prefix, concurrency: 1 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'calendar sync sweep worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
