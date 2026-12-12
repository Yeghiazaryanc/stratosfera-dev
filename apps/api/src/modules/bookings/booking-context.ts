import type { BookingResourceRow, Prisma } from '@stratosfera/db';
import {
  AppError,
  type AvailabilityResource,
  type BookingMode,
  type BusinessHours,
  type TimeInterval,
  parseBusinessHours,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import { ensureAiConfig } from '../shared/dto';
import { ensureDefaultResource } from './resources.service';

type Tx = Prisma.TransactionClient;

export interface BookingSettings {
  bookingMode: BookingMode;
  bufferMinutes: number;
  checkInTime: string;
  checkOutTime: string;
  businessHours: BusinessHours;
  businessAddress: string | null;
  googleMapsUrl: string | null;
  /** Always open: working hours are bypassed for availability and booking. */
  is24x7: boolean;
  depositPaymentUrl: string | null;
  /** Outbound booking webhook target (events are enqueued only when set). */
  bookingWebhookUrl: string | null;
}

export interface BookableService {
  id: string;
  name: string;
  durationMinutes: number;
  priceMinor: number;
  currency: string;
}

export interface BookingContext {
  timezone: string;
  settings: BookingSettings;
  service: BookableService;
  /** Active resources only. */
  resources: BookingResourceRow[];
}

const MINUTE_MS = 60_000;

/** Tenant timezone + AI booking settings (no service lookup). */
export async function loadSettings(
  tx: Tx,
  tenantId: string,
): Promise<{ timezone: string; settings: BookingSettings }> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { timezone: true },
  });
  if (tenant === null) throw new AppError('NOT_FOUND', 'Workspace not found');
  const config = await ensureAiConfig(tx, tenantId);
  return {
    timezone: tenant.timezone,
    settings: {
      bookingMode: config.bookingMode,
      bufferMinutes: config.bookingBufferMinutes,
      checkInTime: config.checkInTime,
      checkOutTime: config.checkOutTime,
      businessHours: parseBusinessHours(config.businessHours),
      businessAddress: config.businessAddress,
      googleMapsUrl: config.googleMapsUrl,
      is24x7: config.is24x7,
      depositPaymentUrl: config.depositPaymentUrl,
      bookingWebhookUrl: config.bookingWebhookUrl,
    },
  };
}

/** Short-TX loader shared by availability and the booking engine. */
export async function loadBookingContext(
  tx: Tx,
  tenantId: string,
  serviceId: string,
): Promise<BookingContext> {
  await ensureDefaultResource(tx, tenantId);
  const { timezone, settings } = await loadSettings(tx, tenantId);
  const service = await tx.service.findFirst({
    where: { id: serviceId, tenantId, isActive: true },
    select: { id: true, name: true, durationMinutes: true, priceMinor: true, currency: true },
  });
  if (service === null) throw new AppError('NOT_FOUND', 'Service not found');
  const resources = await tx.bookingResource.findMany({
    where: { tenantId, isActive: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return { timezone, settings, service, resources };
}

export function toAvailabilityResource(row: BookingResourceRow): AvailabilityResource {
  return { id: row.id, name: row.name, capacity: row.capacity, kind: row.kind };
}

/** CONFIRMED DB bookings per resource overlapping `window` (optionally excluding one booking). */
export async function loadDbBusy(
  tx: Tx,
  tenantId: string,
  resourceIds: readonly string[],
  window: TimeInterval,
  excludeBookingId?: string,
): Promise<Map<string, TimeInterval[]>> {
  const busy = new Map<string, TimeInterval[]>();
  if (resourceIds.length === 0) return busy;
  const rows = await tx.booking.findMany({
    where: {
      tenantId,
      status: 'CONFIRMED',
      resourceId: { in: [...resourceIds] },
      startAt: { lt: window.end },
      endAt: { gt: window.start },
      ...(excludeBookingId !== undefined && { id: { not: excludeBookingId } }),
    },
    select: { resourceId: true, startAt: true, endAt: true },
  });
  for (const row of rows) {
    const list = busy.get(row.resourceId) ?? [];
    list.push({ start: row.startAt, end: row.endAt });
    busy.set(row.resourceId, list);
  }
  return busy;
}

export function widen(window: TimeInterval, minutes: number): TimeInterval {
  return {
    start: new Date(window.start.getTime() - minutes * MINUTE_MS),
    end: new Date(window.end.getTime() + minutes * MINUTE_MS),
  };
}

/**
 * Google FreeBusy per resource: each resource uses its own calendar
 * (`googleCalendarId`) or the tenant default, so a busy calendar only blocks
 * the resources bound to it. Degrades gracefully (logged, empty) on failure.
 */
export async function loadGoogleBusy(
  calendarService: CalendarConnectionService,
  logger: Logger,
  args: {
    tenantId: string;
    resources: readonly BookingResourceRow[];
    window: TimeInterval;
    timezone: string;
    correlationId: string;
  },
): Promise<Map<string, TimeInterval[]>> {
  const perResource = new Map<string, TimeInterval[]>();
  if (args.resources.length === 0) return perResource;
  try {
    const connection = await calendarService.getActiveConnection(args.tenantId);
    if (connection === null) return perResource;
    const calendarOf = (r: BookingResourceRow) => r.googleCalendarId ?? connection.calendarId;
    const byCalendar = await calendarService.getBusyIntervalsByCalendar(args.tenantId, {
      calendarIds: args.resources.map(calendarOf),
      timeMin: args.window.start,
      timeMax: args.window.end,
      timezone: args.timezone,
    });
    if (byCalendar === null) return perResource;
    for (const r of args.resources) {
      perResource.set(r.id, byCalendar.get(calendarOf(r)) ?? []);
    }
  } catch (err: unknown) {
    logger.warn(
      { err, tenantId: args.tenantId, correlationId: args.correlationId },
      'google freebusy unavailable; continuing with database availability only',
    );
    return new Map();
  }
  return perResource;
}

export function mergeBusy(
  ...maps: readonly ReadonlyMap<string, readonly TimeInterval[]>[]
): Map<string, TimeInterval[]> {
  const merged = new Map<string, TimeInterval[]>();
  for (const map of maps) {
    for (const [id, intervals] of map) {
      merged.set(id, [...(merged.get(id) ?? []), ...intervals]);
    }
  }
  return merged;
}
