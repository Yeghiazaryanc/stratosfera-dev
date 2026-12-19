import {
  listWeeklyWinCandidates,
  type WeeklyWinCandidate,
  withTenantContext,
} from '@stratosfera/db';
import {
  WEEKLY_WIN_QUEUE,
  WEEKLY_WIN_SEND_JOB,
  WEEKLY_WIN_TICK_JOB,
  type WeeklyWinSendPayload,
  WeeklyWinSendPayloadSchema,
  isIanaTimezone,
  weeklyWinRanges,
  weeklyWinWindow,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { weeklyWinEmail } from '../notifications/email-messages';
import type { EmailProvider } from '../notifications/email-provider';
import { type ManagerNotice, loadManagerNotice } from '../notifications/manager-recipients';
import type { WeeklyWinQueue } from './weekly-win-queue';

/** A SENDING claim older than this is considered abandoned (crashed worker). */
export const WEEKLY_WIN_CLAIM_STALE_MINUTES = 15;

export interface WeeklyWinDeps {
  emailProvider: EmailProvider;
  webOrigin: string;
  logger: Logger;
  now: () => Date;
}

export interface WeeklyWinTickOutcome {
  candidates: number;
  due: number;
}

/** Hourly tick: enqueue one send per workspace whose local time is Friday 20:xx. */
export async function processWeeklyWinTick(
  deps: {
    queue: Pick<WeeklyWinQueue, 'enqueueSend'>;
    logger: Logger;
    now: () => Date;
    listCandidates?: () => Promise<WeeklyWinCandidate[]>;
  },
  correlationId: string,
): Promise<WeeklyWinTickOutcome> {
  const candidates = await (deps.listCandidates ?? listWeeklyWinCandidates)();
  const now = deps.now();
  let due = 0;
  for (const c of candidates) {
    if (!isIanaTimezone(c.timezone)) {
      deps.logger.warn({ tenantId: c.tenantId, correlationId }, 'weekly win: invalid timezone');
      continue;
    }
    const window = weeklyWinWindow(now, c.timezone);
    if (!window.due) continue;
    due += 1;
    await deps.queue.enqueueSend({ tenantId: c.tenantId, isoWeek: window.isoWeek, correlationId });
  }
  return { candidates: candidates.length, due };
}

export type WeeklyWinSendOutcome =
  | { status: 'sent'; recipients: number; aiCustomers: number; upcomingBookings: number }
  | { status: 'skipped'; reason: 'disabled' | 'already_sent' | 'in_flight' | 'no_recipients' };

interface Claimed {
  notice: ManagerNotice;
  aiCustomers: number;
  upcomingBookings: number;
}

/**
 * One Weekly Win email per (tenant, ISO week):
 * 1. claim the ledger row (insert, or reclaim an abandoned SENDING claim);
 * 2. compute X / Y in the workspace timezone;
 * 3. send outside any TX with one Resend idempotency key PER RECIPIENT;
 * 4. mark SENT. A failed send releases the claim so the BullMQ retry can resend
 *    (recipients already delivered replay via their idempotency keys).
 */
export async function processWeeklyWinSend(
  payload: WeeklyWinSendPayload,
  deps: WeeklyWinDeps,
): Promise<WeeklyWinSendOutcome> {
  const { tenantId, isoWeek, correlationId } = payload;
  const now = deps.now();
  const claim = await withTenantContext(
    tenantId,
    async (tx): Promise<WeeklyWinSendOutcome | Claimed> => {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { timezone: true, weeklyWinEnabled: true },
      });
      if (!tenant.weeklyWinEnabled) return { status: 'skipped', reason: 'disabled' };
      const claimed = await tx.$queryRaw<{ status: string }[]>`
        INSERT INTO weekly_win_emails (tenant_id, iso_week, status, claimed_at)
        VALUES (${tenantId}::uuid, ${isoWeek}, 'SENDING', now())
        ON CONFLICT (tenant_id, iso_week) DO UPDATE SET claimed_at = now()
          WHERE weekly_win_emails.status = 'SENDING'
            AND weekly_win_emails.claimed_at
                < now() - make_interval(mins => ${WEEKLY_WIN_CLAIM_STALE_MINUTES}::int)
        RETURNING status`;
      if (claimed.length === 0) {
        const existing = await tx.weeklyWinEmail.findUnique({
          where: { tenantId_isoWeek: { tenantId, isoWeek } },
          select: { status: true },
        });
        return {
          status: 'skipped',
          reason: existing?.status === 'SENT' ? 'already_sent' : 'in_flight',
        };
      }
      const ranges = weeklyWinRanges(now, tenant.timezone);
      const aiContacts = await tx.booking.findMany({
        where: {
          tenantId,
          bookedBy: 'AI',
          status: { not: 'CANCELLED' },
          createdAt: { gte: ranges.thisWeek.start, lt: ranges.thisWeek.end },
        },
        distinct: ['contactId'],
        select: { contactId: true },
      });
      const upcomingBookings = await tx.booking.count({
        where: {
          tenantId,
          status: 'CONFIRMED',
          startAt: { gte: ranges.nextWeek.start, lt: ranges.nextWeek.end },
        },
      });
      return {
        notice: await loadManagerNotice(tx, tenantId),
        aiCustomers: aiContacts.length,
        upcomingBookings,
      };
    },
  );
  if ('status' in claim) return claim;

  const { notice, aiCustomers, upcomingBookings } = claim;
  if (notice.recipients.length === 0) {
    await markSent(tenantId, isoWeek, deps.now(), {
      aiCustomers,
      upcomingBookings,
      providerMessageId: null,
    });
    return { status: 'skipped', reason: 'no_recipients' };
  }
  const email = weeklyWinEmail(notice.locale, {
    businessName: notice.businessName,
    aiCustomers,
    upcomingBookings,
    calendarUrl: new URL('/bookings', deps.webOrigin).toString(),
    settingsUrl: new URL('/settings', deps.webOrigin).toString(),
  });
  const results = await Promise.allSettled(
    notice.recipients.map((r) =>
      deps.emailProvider.send({
        to: r.email,
        ...email,
        // Unique per Resend request: a shared key would drop the 2nd+ recipient.
        idempotencyKey: `weekly-win-${tenantId}-${isoWeek}-${r.userId}`,
      }),
    ),
  );
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed > 0) {
    // Release the claim so the retry is not mistaken for an in-flight send.
    await withTenantContext(tenantId, (tx) =>
      tx.weeklyWinEmail.deleteMany({ where: { tenantId, isoWeek, status: 'SENDING' } }),
    );
    deps.logger.warn(
      { tenantId, isoWeek, failed, total: results.length, correlationId },
      'weekly win email failed; will retry',
    );
    throw new Error(`Weekly win email failed for ${String(failed)} recipient(s)`);
  }
  const first = results[0];
  await markSent(tenantId, isoWeek, deps.now(), {
    aiCustomers,
    upcomingBookings,
    providerMessageId: first?.status === 'fulfilled' ? first.value.id : null,
  });
  deps.logger.info(
    { tenantId, isoWeek, recipients: results.length, correlationId },
    'weekly win email sent',
  );
  return { status: 'sent', recipients: results.length, aiCustomers, upcomingBookings };
}

async function markSent(
  tenantId: string,
  isoWeek: string,
  sentAt: Date,
  data: { aiCustomers: number; upcomingBookings: number; providerMessageId: string | null },
): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    tx.weeklyWinEmail.update({
      where: { tenantId_isoWeek: { tenantId, isoWeek } },
      data: { status: 'SENT', sentAt, ...data },
    }),
  );
}

export interface WeeklyWinWorker {
  worker: Worker<unknown, WeeklyWinTickOutcome | WeeklyWinSendOutcome>;
  close(): Promise<void>;
}

export function createWeeklyWinWorker(deps: {
  connection: Redis;
  prefix: string;
  queue: Pick<WeeklyWinQueue, 'enqueueSend'>;
  send: WeeklyWinDeps;
  logger: Logger;
}): WeeklyWinWorker {
  const processor = async (
    job: Job<unknown, WeeklyWinTickOutcome | WeeklyWinSendOutcome>,
  ): Promise<WeeklyWinTickOutcome | WeeklyWinSendOutcome> => {
    if (job.name === WEEKLY_WIN_TICK_JOB) {
      const correlationId = `weekly-win-tick-${job.id ?? 'unknown'}`;
      const outcome = await processWeeklyWinTick(
        { queue: deps.queue, logger: deps.logger, now: deps.send.now },
        correlationId,
      );
      deps.logger.info({ correlationId, ...outcome }, 'weekly win tick processed');
      return outcome;
    }
    if (job.name !== WEEKLY_WIN_SEND_JOB) {
      throw new UnrecoverableError(`Unknown weekly win job ${job.name}`);
    }
    const parsed = WeeklyWinSendPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: WEEKLY_WIN_QUEUE }, 'invalid weekly win job');
      throw new UnrecoverableError('Invalid job payload');
    }
    return processWeeklyWinSend(parsed.data, deps.send);
  };
  const worker = new Worker<unknown, WeeklyWinTickOutcome | WeeklyWinSendOutcome>(
    WEEKLY_WIN_QUEUE,
    processor,
    { connection: deps.connection, prefix: deps.prefix, concurrency: 2 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'weekly win worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
