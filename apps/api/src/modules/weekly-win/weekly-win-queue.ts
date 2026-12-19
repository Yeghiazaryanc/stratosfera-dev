import {
  WEEKLY_WIN_QUEUE,
  WEEKLY_WIN_SEND_JOB,
  WEEKLY_WIN_TICK_JOB,
  WEEKLY_WIN_TICK_PATTERN,
  type WeeklyWinSendPayload,
  WeeklyWinSendPayloadSchema,
  type WeeklyWinTickPayload,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

/** Deterministic id (BullMQ forbids ':' in custom ids): one send per (tenant, ISO week). */
export function weeklyWinJobId(tenantId: string, isoWeek: string): string {
  return `weekly-win-${tenantId}-${isoWeek}`;
}

export interface WeeklyWinQueue {
  /** Idempotently registers the hourly UTC tick (BullMQ job scheduler). */
  ensureTickScheduler(): Promise<void>;
  enqueueSend(payload: WeeklyWinSendPayload): Promise<void>;
  close(): Promise<void>;
}

const RETENTION = {
  removeOnComplete: { age: 7 * 86_400, count: 2_000 },
  removeOnFail: { age: 14 * 86_400, count: 2_000 },
} as const;

export function createWeeklyWinQueue(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): WeeklyWinQueue {
  const queue = new Queue<WeeklyWinTickPayload | WeeklyWinSendPayload>(WEEKLY_WIN_QUEUE, {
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
        WEEKLY_WIN_TICK_JOB,
        { pattern: WEEKLY_WIN_TICK_PATTERN, tz: 'UTC' },
        {
          name: WEEKLY_WIN_TICK_JOB,
          data: { correlationId: 'weekly-win-tick' },
          opts: { attempts: 2, backoff: { type: 'fixed', delay: 60_000 }, ...RETENTION },
        },
      );
    },
    async enqueueSend(payload) {
      const data = WeeklyWinSendPayloadSchema.parse(payload);
      // A duplicate id is ignored by BullMQ while the job is retained; the
      // `weekly_win_emails` ledger is the durable guard beyond retention.
      await queue.add(WEEKLY_WIN_SEND_JOB, data, {
        jobId: weeklyWinJobId(data.tenantId, data.isoWeek),
        attempts: 4,
        backoff: { type: 'exponential', delay: 120_000 },
        ...RETENTION,
      });
    },
    async close() {
      await queue.close();
    },
  };
}
