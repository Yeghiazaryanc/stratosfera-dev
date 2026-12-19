import { withTenantContext } from '@stratosfera/db';
import type { Logger } from '../../lib/logger';
import { writeAudit } from '../shared/audit';
import type { CalendarSyncScheduler } from './calendar-sync-queue';

/** Only the near future is pushed after a reconnect (oldest-first, bounded). */
export const RESYNC_HORIZON_DAYS = 90;
export const RESYNC_MAX_BOOKINGS = 500;

export interface ResyncResult {
  enqueued: number;
  selected: number;
}

/**
 * After a Google Calendar (re)connect: future CONFIRMED bookings that never
 * reached Google (`PENDING_SYNC`, or `NOT_CONNECTED` = created while
 * disconnected) are flipped to `PENDING_SYNC` and enqueued on `calendar-sync`.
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
  const ids = await withTenantContext(tenantId, async (tx) => {
    const rows = await tx.booking.findMany({
      where: {
        tenantId,
        status: 'CONFIRMED',
        endAt: { gt: now },
        startAt: { lt: horizon },
        calendarSyncStatus: { in: ['PENDING_SYNC', 'NOT_CONNECTED'] },
      },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: RESYNC_MAX_BOOKINGS,
      select: { id: true },
    });
    const selected = rows.map((r) => r.id);
    if (selected.length === 0) return selected;
    // The sync worker only processes PENDING_SYNC rows.
    await tx.booking.updateMany({
      where: { id: { in: selected }, status: 'CONFIRMED', calendarSyncStatus: 'NOT_CONNECTED' },
      data: { calendarSyncStatus: 'PENDING_SYNC' },
    });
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
  for (const bookingId of ids) {
    await deps.calendarSync.enqueue({ tenantId, bookingId, correlationId });
    enqueued += 1;
  }
  deps.logger.info(
    { tenantId, correlationId, selected: ids.length, enqueued },
    'calendar resync after reconnect',
  );
  return { enqueued, selected: ids.length };
}
