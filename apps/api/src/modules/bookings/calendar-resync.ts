import { withTenantContext } from '@stratosfera/db';
import type { Logger } from '../../lib/logger';
import { writeAudit } from '../shared/audit';
import type { CalendarSyncScheduler } from './calendar-sync-queue';
import { pendingCalendarSync } from './calendar-sync-state';

/** Only the near future is pushed after a reconnect (oldest-first, bounded). */
export const RESYNC_HORIZON_DAYS = 90;
export const RESYNC_MAX_BOOKINGS = 500;

export interface ResyncResult {
  enqueued: number;
  selected: number;
}

/**
 * After a Google Calendar (re)connect: future bookings that Google does not
 * match (`PENDING_SYNC`, `NOT_CONNECTED` = created while disconnected, or
 * `FAILED` = the sweeper gave up) are set to `PENDING_SYNC` and enqueued on
 * `calendar-sync`.
 * The worker patches a known event, looks the event up by its private
 * `stratosferaBookingId` before inserting, and only then creates one, so a
 * replayed resync never duplicates events. Deterministic job ids dedupe.
 */
export async function resyncAfterReconnect(
  deps: { calendarSync: CalendarSyncScheduler; logger: Logger; now: () => Date },
  tenantId: string,
  correlationId: string,
): Promise<ResyncResult> {
  const now = deps.now();
  const horizon = new Date(now.getTime() + RESYNC_HORIZON_DAYS * 86_400_000);
  const bookings = await withTenantContext(tenantId, async (tx) => {
    const rows = await tx.booking.findMany({
      where: {
        tenantId,
        endAt: { gt: now },
        OR: [
          {
            status: 'CONFIRMED',
            calendarSyncStatus: { in: ['PENDING_SYNC', 'NOT_CONNECTED'] },
            startAt: { lt: horizon },
          },
          // The sweeper gave up on these: nothing else retries them, so no horizon.
          { status: { in: ['CONFIRMED', 'CANCELLED'] }, calendarSyncStatus: 'FAILED' },
        ],
      },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: RESYNC_MAX_BOOKINGS,
      select: { id: true },
    });
    if (rows.length === 0) return [];
    // The sync worker only processes PENDING_SYNC rows. The new version gives the
    // jobs ids that no earlier, still retained job can block.
    const selected = await tx.booking.updateManyAndReturn({
      where: { id: { in: rows.map((r) => r.id) }, tenantId },
      data: { ...pendingCalendarSync(now), calendarSyncVersion: { increment: 1 } },
      select: { id: true, calendarSyncVersion: true, startAt: true },
    });
    selected.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    await writeAudit(tx, {
      tenantId,
      actorUserId: null,
      action: 'calendar.resync_enqueued',
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: { count: selected.length },
      correlationId,
    });
    return selected;
  });
  let enqueued = 0;
  for (const { id: bookingId, calendarSyncVersion: version } of bookings) {
    await deps.calendarSync.enqueue({ tenantId, bookingId, correlationId }, { version });
    enqueued += 1;
  }
  deps.logger.info(
    { tenantId, correlationId, selected: bookings.length, enqueued },
    'calendar resync after reconnect',
  );
  return { enqueued, selected: bookings.length };
}
