import { withTenantContext } from '@stratosfera/db';
import {
  AppError,
  CALENDAR_SYNC_QUEUE,
  type CalendarSyncJobPayload,
  CalendarSyncJobPayloadSchema,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import { type CalendarProvider, CalendarProviderError } from '../calendar/calendar-provider';
import { BOOKING_INCLUDE, calendarEventFor } from './booking.service';

export type CalendarSyncOutcome =
  | { status: 'synced'; eventId: string; via: 'updated' | 'recovered' | 'created' }
  | { status: 'skipped'; reason: 'not_found' | 'not_confirmed' | 'not_pending' | 'not_connected' };

export interface CalendarSyncDeps {
  calendarService: Pick<
    CalendarConnectionService,
    'getActiveConnection' | 'withValidGoogleAccessToken'
  >;
  calendarProvider: Pick<CalendarProvider, 'createEvent' | 'updateEvent' | 'findEventByBookingId'>;
}

/** Permanent auth failures: retrying cannot help until the owner reconnects. */
export function isPermanentCalendarSyncError(err: unknown): boolean {
  if (err instanceof AppError) return err.code === 'CONFLICT';
  return (
    err instanceof CalendarProviderError &&
    (err.kind === 'invalid_grant' || err.kind === 'unauthorized')
  );
}

/**
 * Writes the CURRENT state of a PENDING_SYNC booking to Google, idempotently:
 * 1. a known event id → `events.patch` (a 404/410 falls through to 2.);
 * 2. otherwise look the event up by its private `stratosferaBookingId` first
 *    (an earlier insert may have succeeded with a lost response) → patch it;
 * 3. only then `events.insert`.
 * Non-CONFIRMED / already synced bookings and tenants without a connection
 * are skipped (the booking keeps PENDING_SYNC until the next change).
 */
export async function processCalendarSyncJob(
  payload: CalendarSyncJobPayload,
  deps: CalendarSyncDeps,
): Promise<CalendarSyncOutcome> {
  const { tenantId, bookingId } = payload;
  const loaded = await withTenantContext(tenantId, async (tx) => {
    const row = await tx.booking.findFirst({
      where: { id: bookingId, tenantId },
      include: BOOKING_INCLUDE,
    });
    const tenant = await tx.tenant.findUnique({
      where: { id: tenantId },
      select: { timezone: true },
    });
    return row === null || tenant === null ? null : { row, timezone: tenant.timezone };
  });
  if (loaded === null) return { status: 'skipped', reason: 'not_found' };
  const { row, timezone } = loaded;
  if (row.status !== 'CONFIRMED') return { status: 'skipped', reason: 'not_confirmed' };
  if (row.calendarSyncStatus !== 'PENDING_SYNC')
    return { status: 'skipped', reason: 'not_pending' };
  if ((await deps.calendarService.getActiveConnection(tenantId)) === null) {
    return { status: 'skipped', reason: 'not_connected' };
  }

  const event = calendarEventFor(row, timezone);
  const result = await deps.calendarService.withValidGoogleAccessToken(
    tenantId,
    async (token, connection) => {
      const calendarId = row.resource.googleCalendarId ?? connection.calendarId;
      const patch = async (eventId: string): Promise<boolean> => {
        try {
          await deps.calendarProvider.updateEvent(token, calendarId, eventId, event);
          return true;
        } catch (err: unknown) {
          if (err instanceof CalendarProviderError && err.kind === 'not_found') return false;
          throw err;
        }
      };
      if (row.externalCalendarEventId !== null && (await patch(row.externalCalendarEventId))) {
        return { eventId: row.externalCalendarEventId, via: 'updated' as const };
      }
      const found = await deps.calendarProvider.findEventByBookingId(token, calendarId, row.id);
      if (found !== null && (await patch(found))) {
        return { eventId: found, via: 'recovered' as const };
      }
      const created = await deps.calendarProvider.createEvent(token, calendarId, event);
      return { eventId: created.eventId, via: 'created' as const };
    },
  );

  await withTenantContext(tenantId, (tx) =>
    tx.booking.updateMany({
      // Only while still pending: a concurrent change re-queues its own sync.
      where: { id: bookingId, tenantId, status: 'CONFIRMED', calendarSyncStatus: 'PENDING_SYNC' },
      data: { calendarSyncStatus: 'SYNCED', externalCalendarEventId: result.eventId },
    }),
  );
  return { status: 'synced', ...result };
}

export interface CalendarSyncWorker {
  worker: Worker<CalendarSyncJobPayload, CalendarSyncOutcome>;
  close(): Promise<void>;
}

export function createCalendarSyncWorker(deps: {
  connection: Redis;
  prefix: string;
  sync: CalendarSyncDeps;
  logger: Logger;
  concurrency?: number;
}): CalendarSyncWorker {
  const processor = async (
    job: Job<unknown, CalendarSyncOutcome>,
  ): Promise<CalendarSyncOutcome> => {
    const parsed = CalendarSyncJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: CALENDAR_SYNC_QUEUE }, 'invalid calendar sync job');
      throw new UnrecoverableError('Invalid job payload');
    }
    const { tenantId, bookingId, correlationId } = parsed.data;
    try {
      const outcome = await processCalendarSyncJob(parsed.data, deps.sync);
      deps.logger.info(
        { jobId: job.id, tenantId, bookingId, correlationId, outcome },
        'calendar sync processed',
      );
      return outcome;
    } catch (err: unknown) {
      if (isPermanentCalendarSyncError(err)) {
        deps.logger.warn(
          {
            tenantId,
            bookingId,
            correlationId,
            errName: err instanceof Error ? err.name : 'unknown',
          },
          'calendar sync stopped: Google access must be reconnected',
        );
        throw new UnrecoverableError('Google Calendar access is not usable');
      }
      throw err;
    }
  };
  const worker = new Worker<CalendarSyncJobPayload, CalendarSyncOutcome>(
    CALENDAR_SYNC_QUEUE,
    processor,
    { connection: deps.connection, prefix: deps.prefix, concurrency: deps.concurrency ?? 3 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'calendar sync worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
