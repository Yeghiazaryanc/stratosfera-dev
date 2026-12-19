import { type BookingResourceRow, type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type AvailabilityResource,
  type BookingMode,
  type BusinessHours,
  type BusyInterval,
  type CalendarBlocks,
  type CategoryPool,
  type PriceStatus,
  PriceStatusSchema,
  type TimeInterval,
  categoryKey,
  classifyCalendarEvents,
  isIanaTimezone,
  parseBusinessHours,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import { CalendarProviderError } from '../calendar/calendar-provider';
import { CalendarUnavailableError } from './booking-errors';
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
  /** `UNSET` → the price is not filled in: never quote `priceMinor` (0) to customers. */
  priceStatus: PriceStatus;
  currency: string;
  category: string | null;
  /** Normalized `category` (see `categoryKey`). */
  categoryKey: string | null;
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
  // Never let a non-IANA zone reach the engine or Google Calendar.
  if (!isIanaTimezone(tenant.timezone)) {
    throw new AppError('CONFLICT', 'Workspace timezone is invalid. Please update it in Settings.');
  }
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

const SERVICE_SELECT = {
  id: true,
  name: true,
  durationMinutes: true,
  priceMinor: true,
  priceStatus: true,
  currency: true,
  category: true,
} as const;

function toBookableService(row: {
  id: string;
  name: string;
  durationMinutes: number;
  priceMinor: number;
  priceStatus: string;
  currency: string;
  category: string | null;
}): BookableService {
  return {
    ...row,
    // DB CHECK guarantees SET | FREE | UNSET; parse keeps the type honest.
    priceStatus: PriceStatusSchema.parse(row.priceStatus),
    categoryKey: categoryKey(row.category),
  };
}

/** Combined price of several services; null when any of them is not priced yet. */
export function totalQuotablePrice(
  services: readonly Pick<BookableService, 'priceMinor' | 'priceStatus'>[],
  multiplier: number,
): number | null {
  if (services.some((s) => s.priceStatus === 'UNSET')) return null;
  return (
    services.reduce((sum, s) => sum + (s.priceStatus === 'FREE' ? 0 : s.priceMinor), 0) * multiplier
  );
}

async function loadActiveResources(tx: Tx, tenantId: string): Promise<BookingResourceRow[]> {
  return tx.bookingResource.findMany({
    where: { tenantId, isActive: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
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
    select: SERVICE_SELECT,
  });
  if (service === null) throw new AppError('NOT_FOUND', 'Service not found');
  const resources = await loadActiveResources(tx, tenantId);
  return { timezone, settings, service: toBookableService(service), resources };
}

export interface ComboContext {
  timezone: string;
  settings: BookingSettings;
  /** In the requested order (duplicates allowed). */
  services: BookableService[];
  resources: BookingResourceRow[];
}

/** Combo variant: every requested service must exist and be active. */
export async function loadComboContext(
  tx: Tx,
  tenantId: string,
  serviceIds: readonly string[],
): Promise<ComboContext> {
  await ensureDefaultResource(tx, tenantId);
  const { timezone, settings } = await loadSettings(tx, tenantId);
  const rows = await tx.service.findMany({
    where: { id: { in: [...new Set(serviceIds)] }, tenantId, isActive: true },
    select: SERVICE_SELECT,
  });
  const byId = new Map(rows.map((r) => [r.id, toBookableService(r)]));
  const services = serviceIds.map((id) => {
    const service = byId.get(id);
    if (service === undefined) throw new AppError('NOT_FOUND', 'Service not found');
    return service;
  });
  return { timezone, settings, services, resources: await loadActiveResources(tx, tenantId) };
}

export function toAvailabilityResource(row: BookingResourceRow): AvailabilityResource {
  return {
    id: row.id,
    name: row.name,
    capacity: row.capacity,
    kind: row.kind,
    unitCapacity: row.unitCapacity,
    categoryKey: categoryKey(row.category),
  };
}

/** CONFIRMED DB bookings per resource overlapping `window` (optionally excluding one booking). */
export async function loadDbBusy(
  tx: Tx,
  tenantId: string,
  resourceIds: readonly string[],
  window: TimeInterval,
  excludeBookingId?: string,
): Promise<Map<string, BusyInterval[]>> {
  const busy = new Map<string, BusyInterval[]>();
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
    select: { resourceId: true, startAt: true, endAt: true, quantity: true },
  });
  for (const row of rows) {
    const list = busy.get(row.resourceId) ?? [];
    list.push({ start: row.startAt, end: row.endAt, units: row.quantity });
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

export interface CalendarAvailability {
  /** Full blocks + closures per resource (no `units` → whole resource). */
  busy: Map<string, BusyInterval[]>;
  /** Floating `[Category]` blocks pooled over the category's resources per calendar. */
  pools: CategoryPool[];
}

const EMPTY_CALENDAR: CalendarAvailability = { busy: new Map(), pools: [] };

/** Resources of `category` on a calendar; uncategorized ones only when none matches. */
function categoryMembers(
  onCalendar: readonly BookingResourceRow[],
  key: string,
): BookingResourceRow[] {
  const matching = onCalendar.filter((r) => categoryKey(r.category) === key);
  return matching.length > 0
    ? matching
    : onCalendar.filter((r) => categoryKey(r.category) === null);
}

/** Pure: maps per-calendar blocks onto the resources bound to each calendar. */
export function applyCalendarBlocks(
  resources: readonly BookingResourceRow[],
  calendarOf: (r: BookingResourceRow) => string,
  blocksByCalendar: ReadonlyMap<string, CalendarBlocks>,
): CalendarAvailability {
  const busy = new Map<string, BusyInterval[]>();
  const pools: CategoryPool[] = [];
  const push = (id: string, interval: BusyInterval) => {
    const list = busy.get(id) ?? [];
    list.push(interval);
    busy.set(id, list);
  };
  for (const [calendarId, blocks] of blocksByCalendar) {
    const onCalendar = resources.filter((r) => calendarOf(r) === calendarId);
    for (const r of onCalendar) {
      for (const b of blocks.fullBlocks) push(r.id, { start: b.start, end: b.end });
    }
    for (const c of blocks.closures) {
      const targets =
        c.categoryKey === null ? onCalendar : categoryMembers(onCalendar, c.categoryKey);
      for (const r of targets) push(r.id, { start: c.start, end: c.end, closure: true });
    }
    for (const [key, intervals] of blocks.categoryBlocks) {
      const members = categoryMembers(onCalendar, key);
      if (members.length > 0)
        pools.push({ resourceIds: members.map((r) => r.id), blocks: intervals });
    }
  }
  return { busy, pools };
}

/**
 * Google Calendar blocks for every active resource: each resource uses its own
 * calendar (`googleCalendarId`) or the tenant default. Events of the tenant's
 * own bookings are recognised (private props / stored event ids) and skipped,
 * so Postgres stays the single source for them. Degrades gracefully (logged,
 * empty) on failure; event titles are never logged.
 */
export async function loadCalendarBlocks(
  calendarService: CalendarConnectionService,
  logger: Logger,
  args: {
    tenantId: string;
    resources: readonly BookingResourceRow[];
    window: TimeInterval;
    timezone: string;
    correlationId: string;
  },
): Promise<CalendarAvailability> {
  if (args.resources.length === 0) return EMPTY_CALENDAR;
  try {
    const connection = await calendarService.getActiveConnection(args.tenantId);
    if (connection === null) return EMPTY_CALENDAR;
    const ownEventIds = await withTenantContext(args.tenantId, async (tx) => {
      const rows = await tx.booking.findMany({
        where: {
          tenantId: args.tenantId,
          externalCalendarEventId: { not: null },
          startAt: { lt: args.window.end },
          endAt: { gt: args.window.start },
        },
        select: { externalCalendarEventId: true },
      });
      return new Set(
        rows.flatMap((r) =>
          r.externalCalendarEventId === null ? [] : [r.externalCalendarEventId],
        ),
      );
    });
    const calendarOf = (r: BookingResourceRow) => r.googleCalendarId ?? connection.calendarId;
    const byCalendar = await calendarService.listEventsByCalendar(args.tenantId, {
      calendarIds: args.resources.map(calendarOf),
      timeMin: args.window.start,
      timeMax: args.window.end,
      timezone: args.timezone,
    });
    if (byCalendar === null) return EMPTY_CALENDAR;
    const blocks = new Map(
      [...byCalendar].map(([id, events]) => [
        id,
        classifyCalendarEvents(events, { timezone: args.timezone, ownEventIds }),
      ]),
    );
    return applyCalendarBlocks(args.resources, calendarOf, blocks);
  } catch (err: unknown) {
    // Fail closed: provider failures (5xx, timeout, network, bad payload) and
    // access lost mid-call never degrade to database-only availability.
    if (err instanceof CalendarProviderError || err instanceof AppError) {
      const authLost = err instanceof AppError && err.code === 'CONFLICT';
      logger.warn(
        {
          tenantId: args.tenantId,
          correlationId: args.correlationId,
          authLost,
          errName: err.name,
          kind: err instanceof CalendarProviderError ? err.kind : err.code,
        },
        'google calendar events unavailable; failing closed',
      );
      throw new CalendarUnavailableError(authLost, { cause: err });
    }
    throw err;
  }
}

export function mergeBusy(
  ...maps: readonly ReadonlyMap<string, readonly BusyInterval[]>[]
): Map<string, BusyInterval[]> {
  const merged = new Map<string, BusyInterval[]>();
  for (const map of maps) {
    for (const [id, intervals] of map) {
      merged.set(id, [...(merged.get(id) ?? []), ...intervals]);
    }
  }
  return merged;
}
