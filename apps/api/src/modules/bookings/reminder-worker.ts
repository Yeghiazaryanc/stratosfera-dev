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
import { describeWorkerFailure } from '../../lib/worker-failure';
import { messageLocale } from '../ai/language';
import { reminderEmail } from '../notifications/email-messages';
import { type EmailProvider, emailTarget } from '../notifications/email-provider';
import type { MetaOutbound } from '../meta/meta-outbound';
import { AMBIGUOUS_SEND_ALERT } from '../meta/meta-provider';
import { writeAudit } from '../shared/audit';
import {
  type ReminderKey,
  claimReminder,
  markReminderAmbiguous,
  markReminderSent,
  releaseReminder,
} from './reminder-claims';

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
 * when the contact has one, else log only. Throws only when nothing was sent (or
 * the email key makes a repeat harmless), so the claim can be released.
 */
export interface ReminderDispatcher {
  /** `email`, `log`, `whatsapp`, `whatsapp_template`, `instagram` or `unconfirmed`. */
  dispatch(message: ReminderMessage): Promise<{ delivery: string }>;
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
        // Outside any TX; a retryable rejection throws so BullMQ retries the reminder.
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
        // Outside any TX; a failure throws so BullMQ retries the reminder. The key
        // makes that safe even if the first request did reach Resend.
        await emailProvider.send({
          to: emailTo,
          ...email,
          idempotencyKey: `reminder-${message.bookingId}-${message.kind}-${String(message.startAt.getTime())}`,
        });
        delivery = 'email';
      }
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
      return { delivery };
    },
  };
}

export type ReminderOutcome =
  | { status: 'sent' }
  /** The customer may or may not have it; never sent again. Returned once per reminder. */
  | { status: 'unconfirmed' }
  | {
      status: 'skipped';
      reason: 'not_found' | 'not_confirmed' | 'rescheduled' | 'already_sent' | 'in_flight';
    };

/**
 * TX1 re-checks that the booking is still CONFIRMED at the same `startAt` (a
 * cancel / reschedule may have raced the job removal) and claims the reminder;
 * the dispatch runs outside any TX; TX2 records the outcome.
 */
export async function processReminderJob(
  payload: ReminderJobPayload,
  deps: { dispatcher: ReminderDispatcher; isRerun?: boolean; now?: () => Date },
): Promise<ReminderOutcome> {
  const { tenantId } = payload;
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
    if (row === null) return { skipped: 'not_found' } as const;
    if (row.status !== 'CONFIRMED') return { skipped: 'not_confirmed' } as const;
    if (row.startAt.getTime() !== Date.parse(payload.startAt)) {
      return { skipped: 'rescheduled' } as const;
    }
    const key: ReminderKey = {
      tenantId,
      bookingId: payload.bookingId,
      kind: payload.kind,
      startAt: row.startAt,
    };
    const claim = await claimReminder(tx, key, {
      isRerun: deps.isRerun ?? false,
      now: (deps.now ?? (() => new Date()))(),
    });
    if (claim === 'interrupted') return { interrupted: true } as const;
    if (claim !== 'claimed') return { skipped: claim } as const;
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
    return { key, row, config, lastCustomer };
  });
  if ('interrupted' in loaded) return { status: 'unconfirmed' };
  if ('skipped' in loaded) return { status: 'skipped', reason: loaded.skipped };

  const { key, row: booking, config, lastCustomer } = loaded;
  const locale = messageLocale(
    lastCustomer?.mediaTranscript ?? lastCustomer?.body,
    booking.tenant.defaultLanguage,
  );
  let delivery: string;
  try {
    ({ delivery } = await deps.dispatcher.dispatch({
      tenantId,
      bookingId: payload.bookingId,
      kind: payload.kind,
      startAt: booking.startAt,
      contactId: booking.contactId,
      channelType: booking.contact.channelType,
      email: booking.contact.email,
      locale,
      businessName: booking.tenant.name,
      serviceName: booking.service?.name ?? null,
      businessAddress: config?.businessAddress ?? null,
      timezone: booking.tenant.timezone,
      correlationId: payload.correlationId,
    }));
  } catch (err: unknown) {
    // Nothing was sent: release the claim so the BullMQ retry may try again.
    await withTenantContext(tenantId, (tx) => releaseReminder(tx, key));
    throw err;
  }

  // If this fails, the retry finds the open claim and does not send again.
  return withTenantContext(tenantId, async (tx): Promise<ReminderOutcome> => {
    const unconfirmed = delivery === 'unconfirmed';
    if (!unconfirmed) await markReminderSent(tx, key);
    else if (!(await markReminderAmbiguous(tx, key))) {
      return { status: 'skipped', reason: 'already_sent' };
    }
    await writeAudit(tx, {
      tenantId,
      actorUserId: null,
      action: unconfirmed ? 'booking.reminder.unconfirmed' : 'booking.reminder.sent',
      resourceType: 'booking',
      resourceId: payload.bookingId,
      metadata: {
        kind: payload.kind,
        channel: booking.contact.channelType,
        delivery,
        locale,
        startAt: booking.startAt.toISOString(),
      },
      correlationId: payload.correlationId,
    });
    return { status: unconfirmed ? 'unconfirmed' : 'sent' };
  });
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
  const reportUnconfirmed = (payload: ReminderJobPayload): void => {
    deps.logger.error(
      {
        alert: AMBIGUOUS_SEND_ALERT,
        tenantId: payload.tenantId,
        bookingId: payload.bookingId,
        kind: payload.kind,
        correlationId: payload.correlationId,
      },
      'booking reminder outcome unknown; not resending',
    );
  };

  /**
   * No further run will find a claim that the last one left open (it stalled out, or
   * could not save the outcome), so it is recorded here. Never throws.
   */
  const settleAfterFinalFailure = async (data: unknown): Promise<void> => {
    const parsed = ReminderJobPayloadSchema.safeParse(data);
    // Already logged by the processor; without a valid payload nothing was claimed.
    if (!parsed.success) return;
    const { tenantId, bookingId, kind, startAt, correlationId } = parsed.data;
    try {
      const changed = await withTenantContext(tenantId, (tx) =>
        markReminderAmbiguous(tx, { tenantId, bookingId, kind, startAt: new Date(startAt) }),
      );
      if (changed) reportUnconfirmed(parsed.data);
    } catch (err: unknown) {
      deps.logger.error(
        { err, tenantId, bookingId, kind, correlationId },
        'recording an interrupted booking reminder failed',
      );
    }
  };

  const processor = async (job: Job<unknown, ReminderOutcome>): Promise<ReminderOutcome> => {
    const parsed = ReminderJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: BOOKING_REMINDERS_QUEUE }, 'invalid reminder job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const outcome = await processReminderJob(parsed.data, {
      dispatcher: deps.dispatcher,
      // A stalled job runs again without raising `attemptsMade`.
      isRerun: job.attemptsMade > 0 || job.stalledCounter > 0,
    });
    if (outcome.status === 'unconfirmed') reportUnconfirmed(parsed.data);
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
  const settling = new Set<Promise<void>>();
  worker.on('failed', (job, err) => {
    // A failure that will be retried is left alone: the next run settles its claim.
    if (job === undefined || !describeWorkerFailure(worker.name, job, err).finalFailure) return;
    const settled = settleAfterFinalFailure(job.data).finally(() => {
      settling.delete(settled);
    });
    settling.add(settled);
  });
  return {
    worker,
    async close() {
      await worker.close();
      await Promise.all(settling);
    },
  };
}
