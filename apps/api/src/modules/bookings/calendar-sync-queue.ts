import {
  CALENDAR_SYNC_QUEUE,
  type CalendarSyncJobPayload,
  CalendarSyncJobPayloadSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const CALENDAR_SYNC_JOB_NAME = 'calendar-sync';
export const CALENDAR_SYNC_ATTEMPTS = 5;

/** Which state of the booking a job is for; `sweep` > 0 is a re-enqueue by the sweeper. */
export interface CalendarSyncJobRef {
  version: number;
  sweep?: number;
}

/**
 * Deterministic, `:`-free id. BullMQ silently ignores an add while a job with
 * the same id is active or retained, so every version and every sweep needs its
 * own id.
 */
export function calendarSyncJobId(bookingId: string, ref: CalendarSyncJobRef): string {
  const base = `cal-sync-${bookingId}-v${String(ref.version)}`;
  const sweep = ref.sweep ?? 0;
  return sweep === 0 ? base : `${base}-s${String(sweep)}`;
}

/** Producer side of the PENDING_SYNC → Google Calendar retry. */
export interface CalendarSyncScheduler {
  enqueue(payload: CalendarSyncJobPayload, ref: CalendarSyncJobRef): Promise<void>;
  close(): Promise<void>;
}

export function createCalendarSyncScheduler(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): CalendarSyncScheduler {
  const queue = new Queue<CalendarSyncJobPayload>(CALENDAR_SYNC_QUEUE, {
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
    async enqueue(payload, ref) {
      const data = CalendarSyncJobPayloadSchema.parse(payload);
      const swept = (ref.sweep ?? 0) > 0;
      await queue.add(CALENDAR_SYNC_JOB_NAME, data, {
        jobId: calendarSyncJobId(data.bookingId, ref),
        // The sweeper has waited already and brings its own backoff.
        delay: swept ? 0 : 30_000,
        attempts: swept ? 1 : CALENDAR_SYNC_ATTEMPTS,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: { age: 86_400, count: 1_000 },
        removeOnFail: { age: 7 * 86_400, count: 1_000 },
      });
    },
    async close() {
      await queue.close();
    },
  };
}
