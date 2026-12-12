import { withTenantContext } from '@stratosfera/db';
import {
  BOOKING_REMINDERS_QUEUE,
  type LanguageCode,
  type ReminderJobPayload,
  ReminderJobPayloadSchema,
  type ReminderKind,
  toLocalDate,
  toLocalTime,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { messageLocale } from '../ai/language';
import { reminderEmail } from '../notifications/email-messages';
import { type EmailProvider, emailTarget } from '../notifications/email-provider';
import type { MetaOutbound } from '../meta/meta-outbound';
import { writeAudit } from '../shared/audit';

export interface ReminderMessage {
  tenantId: string;
  bookingId: string;
  kind: ReminderKind;
  startAt: Date;
  contactId: string;
  channelType: string;
  /** Contact email; reminders go by email while no Meta channel is connected. */
  email: string | null;
  locale: LanguageCode;
  businessName: string;
  serviceName: string | null;
  businessAddress: string | null;
  timezone: string;
  correlationId: string;
}

/**
 * Delivery seam for reminders. Always called strictly OUTSIDE any DB
 * transaction. WhatsApp / Instagram contacts get a Meta message (freeform in
 * the 24h window, a WhatsApp Utility template outside it); otherwise email
 * when the contact has one, else log + audit.
 */
export interface ReminderDispatcher {
  dispatch(message: ReminderMessage): Promise<void>;
}

export function createLoggingReminderDispatcher(logger: Logger): ReminderDispatcher {
  return createReminderDispatcher({ logger });
}

export function createReminderDispatcher(deps: {
  logger: Logger;
  emailProvider?: EmailProvider;
  meta?: MetaOutbound;
}): ReminderDispatcher {
  const { logger, emailProvider, meta } = deps;
  return {
    async dispatch(message) {
      let delivery = 'log';
      const localDate = toLocalDate(message.startAt, message.timezone);
      const localTime = toLocalTime(message.startAt, message.timezone);
      const email = reminderEmail(message.locale, message.kind, {
        businessName: message.businessName,
        serviceName: message.serviceName,
        localDate,
        localTime,
        businessAddress: message.businessAddress,
      });
      let metaFallback = false;
      if (
        meta !== undefined &&
        (message.channelType === 'WHATSAPP' || message.channelType === 'INSTAGRAM')
      ) {
        // Outside any TX; a retryable failure throws so BullMQ retries the reminder.
        const result = await meta.deliver({
          tenantId: message.tenantId,
          contactId: message.contactId,
          channelType: message.channelType,
          kind: 'reminder',
          text: email.text,
          templateParams: [message.businessName, message.serviceName ?? '—', localDate, localTime],
          locale: message.locale,
          correlationId: message.correlationId,
        });
        if (result.delivery === 'fallback') metaFallback = true;
        else delivery = result.delivery;
      }
      const emailTo = emailTarget(message.email, message.channelType, metaFallback);
      if (delivery === 'log' && emailProvider !== undefined && emailTo !== null) {
        // Outside any TX; a failure throws so BullMQ retries the reminder.
        await emailProvider.send({ to: emailTo, ...email });
        delivery = 'email';
      }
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
            delivery,
            locale: message.locale,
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
          delivery,
          correlationId: message.correlationId,
        },
        'booking reminder dispatched',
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
  const loaded = await withTenantContext(payload.tenantId, async (tx) => {
    const row = await tx.booking.findFirst({
      where: { id: payload.bookingId, tenantId: payload.tenantId },
      select: {
        status: true,
        startAt: true,
        contactId: true,
        conversationId: true,
        contact: { select: { channelType: true, email: true } },
        service: { select: { name: true } },
        tenant: { select: { name: true, timezone: true, defaultLanguage: true } },
      },
    });
    if (row === null) return null;
    const [config, lastCustomer] = await Promise.all([
      tx.aiConfig.findUnique({
        where: { tenantId: payload.tenantId },
        select: { businessAddress: true },
      }),
      row.conversationId === null
        ? Promise.resolve(null)
        : tx.message.findFirst({
            where: { conversationId: row.conversationId, senderType: 'CUSTOMER' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { body: true, mediaTranscript: true },
          }),
    ]);
    return { row, config, lastCustomer };
  });
  const booking = loaded?.row ?? null;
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
    email: booking.contact.email,
    locale: messageLocale(
      loaded?.lastCustomer?.mediaTranscript ?? loaded?.lastCustomer?.body,
      booking.tenant.defaultLanguage,
    ),
    businessName: booking.tenant.name,
    serviceName: booking.service?.name ?? null,
    businessAddress: loaded?.config?.businessAddress ?? null,
    timezone: booking.tenant.timezone,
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
