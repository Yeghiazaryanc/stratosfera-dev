import {
  BOOKING_REMINDERS_QUEUE,
  REMINDER_KINDS,
  REMINDER_OFFSET_MS,
  type ReminderJobPayload,
  ReminderJobPayloadSchema,
  type ReminderKind,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const REMINDER_JOB_NAME = 'booking-reminder';

/** Deterministic id (BullMQ forbids ':' in custom ids): cancel/reschedule can always find it. */
export function reminderJobId(bookingId: string, kind: ReminderKind): string {
  return `reminder-${bookingId}-${kind}`;
}

export interface ReminderTarget {
  tenantId: string;
  bookingId: string;
  startAt: Date;
}

/** Producer side of the 24h / 2h pre-appointment reminders. */
export interface ReminderScheduler {
  /** Replaces any existing reminders of the booking; past reminders are skipped. */
  schedule(target: ReminderTarget, correlationId: string): Promise<ReminderKind[]>;
  cancel(bookingId: string): Promise<void>;
  close(): Promise<void>;
}

/** Pure: which reminders are still in the future and their delays. */
export function planReminders(
  startAt: Date,
  nowMs: number,
): { kind: ReminderKind; delayMs: number }[] {
  return REMINDER_KINDS.map((kind) => ({
    kind,
    delayMs: startAt.getTime() - REMINDER_OFFSET_MS[kind] - nowMs,
  })).filter((r) => r.delayMs > 0);
}

export function createReminderScheduler(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
  now?: () => number;
}): ReminderScheduler {
  const now = options.now ?? Date.now;
  const queue = new Queue<ReminderJobPayload>(BOOKING_REMINDERS_QUEUE, {
    connection: options.connection,
    prefix: options.prefix,
  });
  queue.on('error', (err: Error) => {
    options.logger.warn(
      { err: { name: err.name, message: err.message }, queue: queue.name },
      'bullmq queue error',
    );
  });

  async function removeAll(bookingId: string): Promise<void> {
    for (const kind of REMINDER_KINDS) {
      await queue.remove(reminderJobId(bookingId, kind));
    }
  }

  return {
    async schedule(target, correlationId) {
      await removeAll(target.bookingId);
      const planned = planReminders(target.startAt, now());
      for (const { kind, delayMs } of planned) {
        const payload = ReminderJobPayloadSchema.parse({
          tenantId: target.tenantId,
          bookingId: target.bookingId,
          kind,
          startAt: target.startAt.toISOString(),
          correlationId,
        });
        await queue.add(REMINDER_JOB_NAME, payload, {
          jobId: reminderJobId(target.bookingId, kind),
          delay: delayMs,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { age: 86_400, count: 1_000 },
          removeOnFail: { age: 7 * 86_400, count: 1_000 },
        });
      }
      return planned.map((p) => p.kind);
    },
    async cancel(bookingId) {
      await removeAll(bookingId);
    },
    async close() {
      await queue.close();
    },
  };
}
