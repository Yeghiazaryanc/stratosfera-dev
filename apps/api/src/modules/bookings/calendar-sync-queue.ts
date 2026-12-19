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

/** Deterministic id (BullMQ forbids ':' in custom ids): one pending retry per booking. */
export function calendarSyncJobId(bookingId: string): string {
  return `calendar-sync-${bookingId}`;
}

/** Producer side of the PENDING_SYNC → Google Calendar retry. */
export interface CalendarSyncScheduler {
  enqueue(payload: CalendarSyncJobPayload): Promise<void>;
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
    async enqueue(payload) {
      const data = CalendarSyncJobPayloadSchema.parse(payload);
      const jobId = calendarSyncJobId(data.bookingId);
      // A finished job keeps its id (retention bounds below) and would silently
      // swallow a new add: clear it. A waiting / delayed / active one is reused,
      // so repeated failures never pile up jobs.
      const existing = await queue.getJob(jobId);
      if (existing !== undefined) {
        const state = await existing.getState();
        if (state === 'completed' || state === 'failed') await existing.remove();
        else return;
      }
      await queue.add(CALENDAR_SYNC_JOB_NAME, data, {
        jobId,
        delay: 30_000,
        attempts: CALENDAR_SYNC_ATTEMPTS,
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
