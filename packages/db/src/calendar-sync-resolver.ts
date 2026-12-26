import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './client';

const DueRowSchema = z.object({ tenant_id: z.uuid(), booking_id: z.uuid() });

export interface DueCalendarSync {
  tenantId: string;
  bookingId: string;
}

/**
 * Bookings whose Google Calendar sync is overdue, oldest first (capped at 200
 * in SQL), through the narrow SECURITY DEFINER function
 * `list_due_calendar_syncs` (migration 0014). Returns ids only, so `bookings`
 * keeps ENABLE + FORCE RLS. Runs outside tenant context by design; the caller
 * re-checks and claims every row inside `withTenantContext`.
 */
export async function listDueCalendarSyncs(limit: number): Promise<DueCalendarSync[]> {
  const rows = await prisma.$queryRaw<unknown[]>(
    Prisma.sql`SELECT tenant_id, booking_id FROM list_due_calendar_syncs(${limit}::int)`,
  );
  return rows.map((row) => {
    const parsed = DueRowSchema.parse(row);
    return { tenantId: parsed.tenant_id, bookingId: parsed.booking_id };
  });
}
