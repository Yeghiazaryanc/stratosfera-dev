import { withTenantContext } from '@stratosfera/db';
import type { BookingStatus } from '@stratosfera/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import {
  type CalendarEventInput,
  type CalendarProvider,
  CalendarProviderError,
} from '../calendar/calendar-provider';
import type { CalendarSyncScheduler } from './calendar-sync-queue';

/** Head start of an inline or queued sync before the sweeper steps in. */
export const CALENDAR_SYNC_GRACE_MS = 2 * 60_000;

/** Columns for every change that Google still has to learn about. */
export function pendingCalendarSync(now: Date) {
  return {
    calendarSyncStatus: 'PENDING_SYNC',
    calendarSyncDueAt: new Date(now.getTime() + CALENDAR_SYNC_GRACE_MS),
    calendarSyncSweeps: 0,
  } as const;
}

export interface CalendarPushDeps {
  calendarService: Pick<CalendarConnectionService, 'withValidGoogleAccessToken'>;
  calendarProvider: Pick<
    CalendarProvider,
    'createEvent' | 'updateEvent' | 'deleteEvent' | 'findEventByBookingId'
  >;
  /** Absent → a stale sync waits for the sweeper. */
  calendarSync?: Pick<CalendarSyncScheduler, 'enqueue'>;
  logger: Logger;
  now: () => Date;
}

/** The booking as loaded; `calendarSyncVersion` decides whether the result still counts. */
export interface SyncableBooking {
  id: string;
  tenantId: string;
  status: BookingStatus;
  calendarSyncVersion: number;
  externalCalendarEventId: string | null;
  externalCalendarId: string | null;
  resource: { googleCalendarId: string | null };
}

export type CalendarPushOutcome =
  | { status: 'synced'; eventId: string; via: 'updated' | 'recovered' | 'created' }
  | { status: 'deleted' }
  /** The booking changed meanwhile: it is pending again and re-queued. */
  | { status: 'stale' };

type Pushed =
  | { eventId: string; calendarId: string; via: 'updated' | 'recovered' | 'created' }
  | { eventId: null; deletedId: string | null };

/** An event that is already gone is a successful delete. */
async function deleteIfPresent(
  provider: CalendarPushDeps['calendarProvider'],
  token: string,
  calendarId: string,
  eventId: string,
): Promise<void> {
  try {
    await provider.deleteEvent(token, calendarId, eventId);
  } catch (err: unknown) {
    if (!(err instanceof CalendarProviderError && err.kind === 'not_found')) throw err;
  }
}

/**
 * After overlapping syncs nobody knows which write reached Google last. Raising
 * the version makes every sync still in flight stale too, so only one that
 * starts from here can settle. The 30 s job delay lets the others finish first.
 */
function supersedeAll(now: Date) {
  return { ...pendingAgain(now), calendarSyncVersion: { increment: 1 } };
}

/** Pending again. Sweeps are kept: their job ids may still exist. */
function pendingAgain(now: Date) {
  const { calendarSyncStatus, calendarSyncDueAt } = pendingCalendarSync(now);
  return { calendarSyncStatus, calendarSyncDueAt };
}

/**
 * The event was deleted: a create that fails next must not find the old ids on
 * retry. Pending, because a newer sync may have just called this event synced.
 */
async function forgetEvent(booking: SyncableBooking, eventId: string, now: Date): Promise<void> {
  await withTenantContext(booking.tenantId, (tx) =>
    tx.booking.updateMany({
      where: { id: booking.id, tenantId: booking.tenantId, externalCalendarEventId: eventId },
      data: { externalCalendarEventId: null, externalCalendarId: null, ...pendingAgain(now) },
    }),
  );
}

/**
 * A failed insert may still have reached Google. A calendar id without an event
 * id tells later syncs where to look, even after a move to another calendar.
 */
async function rememberInsertTarget(booking: SyncableBooking, calendarId: string): Promise<void> {
  await withTenantContext(booking.tenantId, (tx) =>
    tx.booking.updateMany({
      where: { id: booking.id, tenantId: booking.tenantId, externalCalendarEventId: null },
      data: { externalCalendarId: calendarId },
    }),
  );
}

/** Makes Google match the loaded booking. No transaction is open during HTTP. */
async function pushToGoogle(
  deps: CalendarPushDeps,
  booking: SyncableBooking,
  event: CalendarEventInput,
  options: { firstWrite: boolean },
): Promise<Pushed> {
  const { calendarProvider: provider } = deps;
  return deps.calendarService.withValidGoogleAccessToken(
    booking.tenantId,
    async (token, connection): Promise<Pushed> => {
      const target = booking.resource.googleCalendarId ?? connection.calendarId;
      const stored = booking.externalCalendarEventId;
      const storedIn = booking.externalCalendarId ?? target;

      if (booking.status === 'CANCELLED') {
        const eventId =
          stored ?? (await provider.findEventByBookingId(token, storedIn, booking.id));
        if (eventId !== null) await deleteIfPresent(provider, token, storedIn, eventId);
        return { eventId: null, deletedId: eventId };
      }

      const patch = async (eventId: string): Promise<boolean> => {
        try {
          await provider.updateEvent(token, target, eventId, event);
          return true;
        } catch (err: unknown) {
          if (err instanceof CalendarProviderError && err.kind === 'not_found') return false;
          throw err;
        }
      };
      if (storedIn !== target) {
        const old = stored ?? (await provider.findEventByBookingId(token, storedIn, booking.id));
        if (old !== null) await deleteIfPresent(provider, token, storedIn, old);
        if (stored !== null) await forgetEvent(booking, stored, deps.now());
      } else if (stored !== null && (await patch(stored))) {
        return { eventId: stored, calendarId: target, via: 'updated' };
      }
      if (!options.firstWrite) {
        // An earlier insert may have succeeded with a lost response.
        const found = await provider.findEventByBookingId(token, target, booking.id);
        if (found !== null && (await patch(found))) {
          return { eventId: found, calendarId: target, via: 'recovered' };
        }
      }
      try {
        const created = await provider.createEvent(token, target, event);
        return { eventId: created.eventId, calendarId: target, via: 'created' };
      } catch (err: unknown) {
        try {
          await rememberInsertTarget(booking, target);
        } catch (storeErr: unknown) {
          // Callers act on Google's error (token refresh, permanent failure): keep it.
          deps.logger.error(
            { err: storeErr, tenantId: booking.tenantId, bookingId: booking.id },
            'calendar insert target could not be stored',
          );
        }
        throw err;
      }
    },
  );
}

const CurrentRowSchema = z.object({ version: z.number().int(), eventId: z.string().nullable() });

type Settled =
  | { kind: 'final' }
  /** `unwanted`: the pushed event is not the booking's event (any more). */
  | { kind: 'stale'; version: number; unwanted: boolean };

/**
 * Stores the result only if the booking is still the version that was pushed.
 * Otherwise Google may now show an old state (or an event of a cancelled
 * booking), so the row becomes pending again and keeps the event ids.
 */
async function settle(booking: SyncableBooking, pushed: Pushed, now: Date): Promise<Settled> {
  const { id, tenantId } = booking;
  return withTenantContext(tenantId, async (tx): Promise<Settled> => {
    const rows = await tx.$queryRaw<unknown[]>`
      SELECT calendar_sync_version AS "version", external_calendar_event_id AS "eventId"
        FROM bookings
       WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid
         FOR UPDATE`;
    // Deleted together with its workspace: nothing left to track.
    if (rows.length === 0) return { kind: 'final' };
    const current = CurrentRowSchema.parse(rows[0]);
    const ids =
      pushed.eventId === null
        ? { externalCalendarEventId: null, externalCalendarId: null }
        : { externalCalendarEventId: pushed.eventId, externalCalendarId: pushed.calendarId };

    // A parallel sync stored another event first: that one stays, ours is a duplicate.
    const extraEvent =
      pushed.eventId !== null &&
      current.eventId !== null &&
      current.eventId !== pushed.eventId &&
      current.eventId !== booking.externalCalendarEventId;

    // An older sync deleted the event we patched, or stored one we did not delete.
    const eventChanged =
      pushed.eventId === null
        ? current.eventId !== null && current.eventId !== pushed.deletedId
        : current.eventId === null && pushed.eventId === booking.externalCalendarEventId;

    if (current.version === booking.calendarSyncVersion && !extraEvent && !eventChanged) {
      await tx.booking.update({
        where: { id },
        data: {
          ...ids,
          calendarSyncStatus: pushed.eventId === null ? 'NOT_CONNECTED' : 'SYNCED',
          calendarSyncDueAt: null,
        },
      });
      return { kind: 'final' };
    }
    const { calendarSyncVersion: version } = await tx.booking.update({
      where: { id },
      data: {
        ...(pushed.eventId !== null && !extraEvent && !eventChanged && ids),
        ...supersedeAll(now),
      },
      select: { calendarSyncVersion: true },
    });
    return { kind: 'stale', version, unwanted: extraEvent || eventChanged };
  });
}

/**
 * A failed write may still have reached Google. If the booking changed since it
 * was loaded, the newer sync may already be final, so it has to run once more.
 * Returns the version to sync, or null when ours is still the current one.
 */
async function reopenIfOvertaken(booking: SyncableBooking, now: Date): Promise<number | null> {
  const [row] = await withTenantContext(booking.tenantId, (tx) =>
    tx.booking.updateManyAndReturn({
      where: {
        id: booking.id,
        tenantId: booking.tenantId,
        calendarSyncVersion: { not: booking.calendarSyncVersion },
      },
      data: supersedeAll(now),
      select: { calendarSyncVersion: true },
    }),
  );
  return row?.calendarSyncVersion ?? null;
}

/** Makes the booking pending under a new version, whatever its state. Null: it no longer exists. */
async function reopen(booking: SyncableBooking, now: Date): Promise<number | null> {
  const [row] = await withTenantContext(booking.tenantId, (tx) =>
    tx.booking.updateManyAndReturn({
      where: { id: booking.id, tenantId: booking.tenantId },
      data: supersedeAll(now),
      select: { calendarSyncVersion: true },
    }),
  );
  return row?.calendarSyncVersion ?? null;
}

/**
 * Brings the Google event in line with `booking` (create, patch, move or
 * delete), used by the request path and the `calendar-sync` worker alike.
 * Throws when Google fails; the row then stays PENDING_SYNC.
 */
export async function pushBookingToCalendar(
  deps: CalendarPushDeps,
  booking: SyncableBooking,
  event: CalendarEventInput,
  options: { correlationId: string; firstWrite?: boolean },
): Promise<CalendarPushOutcome> {
  const { logger } = deps;
  const { id: bookingId, tenantId } = booking;
  const { correlationId } = options;
  const fields = { tenantId, bookingId, correlationId };
  const enqueueCurrent = async (version: number): Promise<void> => {
    try {
      await deps.calendarSync?.enqueue(fields, { version });
    } catch (err: unknown) {
      // The row is pending with a due date: the sweeper picks it up.
      logger.error({ err, ...fields }, 'calendar sync enqueue failed');
    }
  };

  let pushed: Pushed;
  let settled: Settled;
  try {
    pushed = await pushToGoogle(deps, booking, event, { firstWrite: options.firstWrite ?? false });
    settled = await settle(booking, pushed, deps.now());
  } catch (err: unknown) {
    try {
      const newer = await reopenIfOvertaken(booking, deps.now());
      if (newer !== null) await enqueueCurrent(newer);
    } catch (reopenErr: unknown) {
      logger.error({ err: reopenErr, ...fields }, 'overtaken calendar sync could not be reopened');
    }
    throw err;
  }
  if (settled.kind === 'final') {
    return pushed.eventId === null
      ? { status: 'deleted' }
      : { status: 'synced', eventId: pushed.eventId, via: pushed.via };
  }

  logger.warn(
    { ...fields, pushedVersion: booking.calendarSyncVersion, currentVersion: settled.version },
    'calendar sync was overtaken by a newer change; syncing again',
  );
  let { version } = settled;
  if (settled.unwanted && pushed.eventId !== null) {
    // A duplicate, or an event that was deleted before our late patch arrived:
    // Google revives a deleted event on update, and nothing would point to it.
    const { eventId, calendarId } = pushed;
    try {
      await deps.calendarService.withValidGoogleAccessToken(tenantId, (token) =>
        deleteIfPresent(deps.calendarProvider, token, calendarId, eventId),
      );
    } catch (err: unknown) {
      logger.error({ err, ...fields }, 'unwanted calendar event could not be deleted');
    }
    // A sync that started after `settle` may have adopted this very event just
    // before the delete, and would count as synced without one: run once more.
    try {
      version = (await reopen(booking, deps.now())) ?? version;
    } catch (err: unknown) {
      logger.error({ err, ...fields }, 'calendar sync could not be reopened after a delete');
    }
  }
  await enqueueCurrent(version);
  return { status: 'stale' };
}
