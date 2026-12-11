import { withTenantContext } from '@stratosfera/db';
import {
  BOOKING_REMINDERS_QUEUE,
  type ReminderJobPayload,
  ReminderJobPayloadSchema,
  type ReminderKind,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { writeAudit } from '../shared/audit';

export interface ReminderMessage {
  tenantId: string;
  bookingId: string;
  kind: ReminderKind;
  startAt: Date;
  contactId: string;
  channelType: string;
  correlationId: string;
}

/**
 * Delivery seam for reminders. Sprint 2A logs + audits; Phase 4 plugs in
 * WhatsApp / Instagram template messaging behind this interface.
 */
export interface ReminderDispatcher {
  dispatch(message: ReminderMessage): Promise<void>;
}

export function createLoggingReminderDispatcher(logger: Logger): ReminderDispatcher {
  return {
    async dispatch(message) {
      await withTenantContext(message.tenantId, (tx) =>
        writeAudit(tx, {
          tenantId: message.tenantId,
          actorUserId: null,
          action: 'booking.reminder.sent',
          resourceType: 'booking',
          resourceId: message.bookingId,
          metadata: {
            kind: message.kind,
            channel: message.channelType,
            delivery: 'log',
            startAt: message.startAt.toISOString(),
          },
          correlationId: message.correlationId,
        }),
      );
      // No customer PII in logs: ids only.
      logger.info(
        {
          tenantId: message.tenantId,
          bookingId: message.bookingId,
          contactId: message.contactId,
          kind: message.kind,
          correlationId: message.correlationId,
        },
        'booking reminder dispatched (log delivery)',
      );
    },
  };
}

export type ReminderOutcome =
  { status: 'sent' } | { status: 'skipped'; reason: 'not_found' | 'not_confirmed' | 'rescheduled' };

/**
 * Pure-ish processor: re-checks in a tenant TX that the booking is still
 * CONFIRMED at the same `startAt` (a cancel / reschedule may have raced the
 * job removal), then dispatches.
 */
export async function processReminderJob(
  payload: ReminderJobPayload,
  deps: { dispatcher: ReminderDispatcher },
): Promise<ReminderOutcome> {
  const booking = await withTenantContext(payload.tenantId, (tx) =>
    tx.booking.findFirst({
      where: { id: payload.bookingId, tenantId: payload.tenantId },
      select: {
        status: true,
        startAt: true,
        contactId: true,
        contact: { select: { channelType: true } },
      },
    }),
  );
  if (booking === null) return { status: 'skipped', reason: 'not_found' };
  if (booking.status !== 'CONFIRMED') return { status: 'skipped', reason: 'not_confirmed' };
  if (booking.startAt.getTime() !== Date.parse(payload.startAt)) {
    return { status: 'skipped', reason: 'rescheduled' };
  }
  await deps.dispatcher.dispatch({
    tenantId: payload.tenantId,
    bookingId: payload.bookingId,
    kind: payload.kind,
    startAt: booking.startAt,
    contactId: booking.contactId,
    channelType: booking.contact.channelType,
    correlationId: payload.correlationId,
  });
  return { status: 'sent' };
}

export interface BookingReminderWorker {
  worker: Worker<ReminderJobPayload, ReminderOutcome>;
  close(): Promise<void>;
}

export function createBookingReminderWorker(deps: {
  connection: Redis;
  prefix: string;
  dispatcher: ReminderDispatcher;
  logger: Logger;
  concurrency?: number;
}): BookingReminderWorker {
  const processor = async (job: Job<unknown, ReminderOutcome>): Promise<ReminderOutcome> => {
    const parsed = ReminderJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: BOOKING_REMINDERS_QUEUE }, 'invalid reminder job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const outcome = await processReminderJob(parsed.data, { dispatcher: deps.dispatcher });
    deps.logger.info(
      {
        jobId: job.id,
        bookingId: parsed.data.bookingId,
        correlationId: parsed.data.correlationId,
        outcome,
      },
      'booking reminder processed',
    );
    return outcome;
  };
  const worker = new Worker<ReminderJobPayload, ReminderOutcome>(
    BOOKING_REMINDERS_QUEUE,
    processor,
    { connection: deps.connection, prefix: deps.prefix, concurrency: deps.concurrency ?? 5 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'booking reminder worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
