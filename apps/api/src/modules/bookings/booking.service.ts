import { randomUUID } from 'node:crypto';
import {
  type BookingResourceRow,
  type Prisma,
  isExclusionViolation,
  withTenantContext,
} from '@stratosfera/db';
import {
  AppError,
  type AvailabilityResource,
  type BookingDto,
  type BookingMode,
  type BookingPage,
  BookingSchema,
  type BusyInterval,
  CALENDAR_PRIVATE_BOOKING_ID,
  CALENDAR_PRIVATE_COMBO_GROUP_ID,
  CALENDAR_PRIVATE_RESOURCE_ID,
  type CalendarSyncStatus,
  type CategoryPool,
  DEFAULT_MIN_LEAD_MINUTES,
  type ListBookingsQuery,
  type PriceStatus,
  type TimeInterval,
  bookableResources,
  categoryTitlePrefix,
  computeComboAvailability,
  computeStay,
  freeResourceIds,
  isAfterHours,
  isWithinBusinessHours,
  toLocalDate,
  weekdayOfLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import type { CalendarEventInput, CalendarProvider } from '../calendar/calendar-provider';
import { writeAudit } from '../shared/audit';
import {
  type BookingContext,
  type CalendarAvailability,
  loadBookingContext,
  loadCalendarBlocks,
  loadComboContext,
  loadDbBusy,
  mergeBusy,
  toAvailabilityResource,
  totalQuotablePrice,
  widen,
} from './booking-context';
import {
  type Attendee,
  type AttendeeResolution,
  OWN_BOOKING,
  aiContactPatch,
  friendNotes,
  resolveAttendee,
} from './attendee';
import {
  ComboRescheduleError,
  DuplicateBookingError,
  multiDayRejection,
  slotUnavailable,
} from './booking-errors';
import type { CalendarSyncScheduler } from './calendar-sync-queue';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import type { ReminderScheduler } from './reminder-queue';
import type { OutboundWebhookScheduler } from '../webhooks/outbound-webhook-queue';

type Tx = Prisma.TransactionClient;

const MINUTE_MS = 60_000;
const NO_OVERLAP_CONSTRAINT = 'bookings_no_overlap_confirmed';
const UNIT_CAPACITY_CONSTRAINT = 'bookings_unit_capacity';

export const BOOKING_INCLUDE = {
  service: { select: { name: true, category: true } },
  resource: { select: { name: true, kind: true, googleCalendarId: true, category: true } },
  contact: { select: { displayName: true, phone: true, email: true } },
} as const;
export type BookingWithRelations = Prisma.BookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;

export function toBookingDto(row: BookingWithRelations): BookingDto {
  return BookingSchema.parse({
    id: row.id,
    status: row.status,
    bookingMode: row.bookingMode,
    serviceId: row.serviceId,
    serviceName: row.service?.name ?? null,
    resourceId: row.resourceId,
    resourceName: row.resource.name,
    resourceKind: row.resource.kind,
    contactId: row.contactId,
    customerName: row.contact.displayName,
    customerPhone: row.contact.phone,
    customerEmail: row.contact.email,
    conversationId: row.conversationId,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    partySize: row.partySize,
    adultsCount: row.adultsCount,
    childrenCount: row.childrenCount,
    quantity: row.quantity,
    comboGroupId: row.comboGroupId,
    comboPosition: row.comboPosition,
    estimatedValueMinor: row.estimatedValueMinor,
    currency: row.currency,
    isAfterHoursBooking: row.isAfterHoursBooking,
    bookedBy: row.bookedBy,
    calendarSyncStatus: row.calendarSyncStatus,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** Who books: staff in `/bookings` (HUMAN) or the AI tool (scoped to its contact). */
export type BookingActor =
  { kind: 'HUMAN'; userId: string } | { kind: 'AI'; conversationId: string; contactId: string };

export interface BookingTime {
  startAt?: Date;
  checkInDate?: string;
  checkOutDate?: string;
}

export interface CreateBookingInput extends BookingTime {
  serviceId: string;
  resourceId?: string;
  partySize?: number;
  adultsCount?: number;
  childrenCount?: number;
  /** Parallel units (rooms / tables / beds) booked at once; default 1. */
  quantity?: number;
  customerName: string;
  customerPhone?: string;
  /** Normalized (lowercase) email for reminders / Review Booster. */
  customerEmail?: string;
  /** AI only: booking made by the customer for someone else. */
  attendee?: Attendee;
  notes?: string;
  idempotencyKey: string;
}

export interface CreateComboInput {
  /** 2–3 service ids, in the order they are performed. */
  serviceIds: string[];
  /** First leg start (resolved from tenant-local date + time). */
  startAt: Date;
  /** Optional per-leg resource choice (same index as `serviceIds`). */
  legResourceIds?: (string | undefined)[];
  quantity?: number;
  partySize?: number;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  attendee?: Attendee;
  notes?: string;
  /** Base key; each leg uses `<key>:leg<n>`. */
  idempotencyKey: string;
}

export interface ComboResult {
  comboGroupId: string;
  /** Ordered by `comboPosition`. */
  legs: BookingDto[];
  created: boolean;
  /** Per leg: Google event written (false → PENDING_SYNC, retried in the background). */
  calendarSynced: boolean[];
  /** null when any leg's service is not priced yet (`UNSET`) — never quote a partial total. */
  totalValueMinor: number | null;
  hasUnsetPrice: boolean;
  businessAddress: string | null;
  googleMapsUrl: string | null;
  depositPaymentUrl: string | null;
}

export interface RescheduleBookingInput extends BookingTime {
  resourceId?: string;
}

export interface BookingResult {
  booking: BookingDto;
  /** Price status of the booked service (`UNSET` → the value is not quotable). */
  priceStatus: PriceStatus;
  /** False when an idempotent retry returned the existing booking. */
  created: boolean;
  calendarSynced: boolean;
  businessAddress: string | null;
  googleMapsUrl: string | null;
  /** Tenant deposit link, returned after a confirmed booking. */
  depositPaymentUrl: string | null;
}

export interface BookingServiceDeps {
  calendarService: CalendarConnectionService;
  calendarProvider: CalendarProvider;
  reminders: ReminderScheduler;
  /** PENDING_SYNC retries (absent → failed syncs stay PENDING_SYNC until the next change). */
  calendarSync?: CalendarSyncScheduler;
  /** Review Booster + follow-up cancellation (absent → engagement jobs are not touched). */
  engagement?: EngagementScheduler;
  /** Outbound booking webhooks (absent → no events are enqueued). */
  outboundWebhooks?: OutboundWebhookScheduler;
  logger: Logger;
  now: () => Date;
}

interface PlannedInterval {
  mode: BookingMode;
  interval: TimeInterval;
  estimatedValueMinor: number;
  /** Guests the resource must seat (TABLE party / MULTI_DAY adults + children). */
  guests: number | undefined;
}

// ---------------------------------------------------------------------------
// Cursor over (startAt, id)
// ---------------------------------------------------------------------------

const BookingCursorSchema = z.object({ s: z.iso.datetime(), i: z.uuid() });

function encodeBookingCursor(row: { startAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ s: row.startAt.toISOString(), i: row.id })).toString(
    'base64url',
  );
}

function decodeBookingCursor(raw: string): { startAt: Date; id: string } {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch (err: unknown) {
    throw new AppError('VALIDATION_ERROR', 'Invalid cursor', {
      fieldErrors: { cursor: ['Invalid or expired cursor'] },
      cause: err,
    });
  }
  const parsed = BookingCursorSchema.safeParse(json);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Invalid cursor', {
      fieldErrors: { cursor: ['Invalid or expired cursor'] },
    });
  }
  return { startAt: new Date(parsed.data.s), id: parsed.data.i };
}

// ---------------------------------------------------------------------------
// Pure planning helpers
// ---------------------------------------------------------------------------

interface GuestCounts {
  partySize?: number;
  adultsCount?: number;
  childrenCount?: number;
  quantity?: number;
}

/**
 * Closing-time boundary guard. A start inside opening hours whose service
 * would run past closing gets a distinct message, so the assistant can say
 * "we close at 18:00" instead of a generic "outside working hours".
 */
function assertWithinWorkingHours(
  ctx: Pick<BookingContext, 'timezone' | 'settings'>,
  interval: TimeInterval,
): void {
  const options = { is24x7: ctx.settings.is24x7 };
  if (isWithinBusinessHours(interval, ctx.timezone, ctx.settings.businessHours, options)) return;
  const startsOpen = isWithinBusinessHours(
    { start: interval.start, end: new Date(interval.start.getTime() + MINUTE_MS) },
    ctx.timezone,
    ctx.settings.businessHours,
    options,
  );
  if (startsOpen) {
    const day =
      ctx.settings.businessHours[weekdayOfLocalDate(toLocalDate(interval.start, ctx.timezone))];
    throw slotUnavailable(
      `This service would end after closing time (${day.close}); choose an earlier start`,
    );
  }
  throw slotUnavailable('This time is outside working hours');
}

/** Adults for a stay: explicit count, else the generic party size, else 1. */
function stayAdults(guests: GuestCounts): number {
  return guests.adultsCount ?? guests.partySize ?? 1;
}

function planInterval(
  ctx: BookingContext,
  time: BookingTime,
  guests: GuestCounts,
  actor: BookingActor,
  now: Date,
): PlannedInterval {
  if (time.checkInDate !== undefined && time.checkOutDate !== undefined) {
    const stay = computeStay(time.checkInDate, time.checkOutDate);
    if (!stay.ok) throw multiDayRejection(stay.reason);
    const interval = {
      start: zonedDateTimeToUtc(time.checkInDate, ctx.settings.checkInTime, ctx.timezone),
      end: zonedDateTimeToUtc(time.checkOutDate, ctx.settings.checkOutTime, ctx.timezone),
    };
    if (time.checkInDate < toLocalDate(now, ctx.timezone)) {
      throw multiDayRejection('CHECKIN_IN_PAST');
    }
    return {
      mode: 'MULTI_DAY',
      interval,
      estimatedValueMinor: stay.nightsCount * ctx.service.priceMinor * (guests.quantity ?? 1),
      guests: Math.max(1, stayAdults(guests) + (guests.childrenCount ?? 0)),
    };
  }
  if (time.startAt === undefined) {
    throw new AppError('VALIDATION_ERROR', 'Provide startAt, or checkInDate and checkOutDate');
  }
  const interval = {
    start: time.startAt,
    end: new Date(time.startAt.getTime() + ctx.service.durationMinutes * MINUTE_MS),
  };
  // The AI must leave the business a minimum lead time; staff may book "now".
  const leadMs = actor.kind === 'AI' ? DEFAULT_MIN_LEAD_MINUTES * MINUTE_MS : 0;
  if (interval.start.getTime() < now.getTime() + leadMs) {
    throw new AppError('VALIDATION_ERROR', 'This time is in the past or too soon', {
      fieldErrors: { startAt: ['Choose a later time'] },
    });
  }
  assertWithinWorkingHours(ctx, interval);
  const mode: BookingMode = ctx.settings.bookingMode === 'TABLE' ? 'TABLE' : 'HOURLY';
  return {
    mode,
    interval,
    estimatedValueMinor: ctx.service.priceMinor * (guests.quantity ?? 1),
    guests: mode === 'TABLE' ? (guests.partySize ?? 1) : undefined,
  };
}

/**
 * Candidate resources, best fit first; `preferredId` first when it qualifies.
 * Category eligibility applies to explicitly requested resources too.
 */
function candidateResources(
  ctx: BookingContext,
  plan: PlannedInterval,
  requestedId: string | undefined,
  preferredId?: string,
): BookingResourceRow[] {
  let pool = ctx.resources;
  if (plan.mode === 'MULTI_DAY') pool = pool.filter((r) => r.kind === 'ROOM');
  const fitting = bookableResources(
    pool.map(toAvailabilityResource),
    ctx.service.categoryKey,
    plan.guests,
  );
  const byId = new Map(pool.map((r) => [r.id, r]));
  let ordered = fitting.flatMap((r) => {
    const row = byId.get(r.id);
    return row === undefined ? [] : [row];
  });
  if (requestedId !== undefined) {
    if (!ctx.resources.some((r) => r.id === requestedId)) {
      throw new AppError('NOT_FOUND', 'Resource not found');
    }
    ordered = ordered.filter((r) => r.id === requestedId);
    if (ordered.length === 0) {
      throw slotUnavailable('This resource cannot host this booking');
    }
  }
  if (ordered.length === 0) {
    throw slotUnavailable(
      plan.guests !== undefined && plan.guests > 1
        ? `No ${plan.mode === 'MULTI_DAY' ? 'room' : 'table'} can host ${String(plan.guests)} guests`
        : 'No bookable resource is available',
    );
  }
  if (preferredId !== undefined) {
    ordered.sort((a, b) => Number(b.id === preferredId) - Number(a.id === preferredId));
  }
  return ordered;
}

interface AllocationContext {
  busy: ReadonlyMap<string, readonly BusyInterval[]>;
  pools: readonly CategoryPool[];
  allResources: readonly AvailabilityResource[];
}

function pickFreeResource(
  candidates: readonly BookingResourceRow[],
  interval: TimeInterval,
  allocation: AllocationContext,
  bufferMinutes: number,
  quantity: number,
): BookingResourceRow | null {
  const free = freeResourceIds(candidates.map(toAvailabilityResource), {
    interval,
    busyIntervalsByResource: allocation.busy,
    bufferMinutes,
    quantity,
    categoryPools: allocation.pools,
    allResources: allocation.allResources,
  });
  const first = free[0];
  return first === undefined ? null : (candidates.find((r) => r.id === first) ?? null);
}

function allocationOf(
  ctx: Pick<BookingContext, 'resources'>,
  db: ReadonlyMap<string, readonly BusyInterval[]>,
  google: CalendarAvailability,
): AllocationContext {
  return {
    busy: mergeBusy(db, google.busy),
    pools: google.pools,
    allResources: ctx.resources.map(toAvailabilityResource),
  };
}

/**
 * AI duplicate guard: the contact's active booking overlapping `interval`
 * (half-open, so back-to-back slots never count), excluding `excludeId`.
 */
async function findOverlappingActiveBooking(
  tx: Tx,
  tenantId: string,
  contactId: string,
  interval: TimeInterval,
  excludeId?: string,
): Promise<DuplicateBookingError | null> {
  const row = await tx.booking.findFirst({
    where: {
      tenantId,
      contactId,
      status: { in: ['PENDING', 'CONFIRMED'] },
      startAt: { lt: interval.end },
      endAt: { gt: interval.start },
      ...(excludeId !== undefined && { id: { not: excludeId } }),
    },
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      startAt: true,
      endAt: true,
      service: { select: { name: true } },
      resource: { select: { name: true } },
    },
  });
  if (row === null) return null;
  return new DuplicateBookingError({
    id: row.id,
    serviceName: row.service?.name ?? null,
    resourceName: row.resource.name,
    startAt: row.startAt,
    endAt: row.endAt,
  });
}

export async function lockTenantBookings(tx: Tx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId} || ':booking'))`;
}

export interface ContactDetails {
  name: string;
  phone?: string | undefined;
  /** Already normalized (trimmed + lowercase) by `CustomerEmailSchema`. */
  email?: string | undefined;
  /** AI "booking for someone else": the person attending (not the requester). */
  attendee?: Attendee | undefined;
}

export interface ResolvedContact {
  contactId: string;
  /** Own vs on-behalf booking (always own for HUMAN actors). */
  resolution: AttendeeResolution;
}

/**
 * Stable identity of a staff-created (MANUAL) contact: phone first, then
 * email, otherwise a fresh name-only contact.
 */
export function manualExternalUserId(details: ContactDetails, uuid: () => string): string {
  if (details.phone !== undefined) return `phone:${details.phone}`;
  if (details.email !== undefined) return `email:${details.email}`;
  return `manual:${uuid()}`;
}

/**
 * Contact of the booking / waitlist entry; AI actors always use their own
 * conversation contact. For AI actors the contact is only ever backfilled
 * (missing name / phone / email) — never overwritten, so a booking made for a
 * friend can never rewrite the requester's earlier bookings.
 */
export async function resolveContact(
  tx: Tx,
  tenantId: string,
  actor: BookingActor,
  details: ContactDetails,
): Promise<ResolvedContact> {
  const { name, phone, email } = details;
  if (actor.kind === 'AI') {
    const contact = await tx.contact.findFirstOrThrow({
      where: { id: actor.contactId, tenantId },
      select: { displayName: true, phone: true, email: true },
    });
    const resolution = resolveAttendee(contact, {
      customerName: name,
      customerPhone: phone,
      attendee: details.attendee,
    });
    const patch = aiContactPatch(contact, details, resolution);
    if (Object.keys(patch).length > 0) {
      await tx.contact.update({ where: { id: actor.contactId }, data: patch });
    }
    return { contactId: actor.contactId, resolution };
  }
  const externalUserId = manualExternalUserId(details, randomUUID);
  const contact = await tx.contact.upsert({
    where: {
      tenantId_channelType_externalUserId: { tenantId, channelType: 'MANUAL', externalUserId },
    },
    create: {
      tenantId,
      channelType: 'MANUAL',
      externalUserId,
      displayName: name,
      phone: phone ?? null,
      email: email ?? null,
    },
    update: {
      displayName: name,
      ...(phone !== undefined && { phone }),
      ...(email !== undefined && { email }),
    },
    select: { id: true },
  });
  return { contactId: contact.id, resolution: OWN_BOOKING };
}

async function findOwnBooking(
  tx: Tx,
  tenantId: string,
  id: string,
  actor: BookingActor,
): Promise<BookingWithRelations> {
  const row = await tx.booking.findFirst({
    where: { id, tenantId, ...(actor.kind === 'AI' && { contactId: actor.contactId }) },
    include: BOOKING_INCLUDE,
  });
  if (row === null) throw new AppError('NOT_FOUND', 'Booking not found');
  return row;
}

function mapConstraintError(err: unknown): unknown {
  return isExclusionViolation(err, NO_OVERLAP_CONSTRAINT) ||
    isExclusionViolation(err, UNIT_CAPACITY_CONSTRAINT)
    ? slotUnavailable()
    : err;
}

/** Serializes every booking write of a tenant (same key as the DB unit guard). */
export async function lockResourcesForUpdate(
  tx: Tx,
  resourceIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(resourceIds)].sort();
  if (ids.length === 0) return;
  // Sorted ids: concurrent multi-resource writers always lock in the same order.
  await tx.$queryRaw`SELECT id FROM booking_resources WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
}

/**
 * Google event of a booking: `[Category] ` title prefix (resource category,
 * else service category) so shared-calendar readers see the category, plus
 * private ids so availability never double-counts the app's own events.
 */
export function calendarEventFor(row: BookingWithRelations, timezone: string): CalendarEventInput {
  const who = row.contact.displayName ?? 'Customer';
  const lines = [
    `Customer: ${who}`,
    ...(row.contact.phone === null ? [] : [`Phone: ${row.contact.phone}`]),
    ...(row.partySize === null ? [] : [`Guests: ${String(row.partySize)}`]),
    ...(row.quantity > 1 ? [`Units: ${String(row.quantity)}`] : []),
    ...(row.notes === null ? [] : [`Notes: ${row.notes}`]),
    `Booked via Stratosfera (${row.id})`,
  ];
  const prefix = categoryTitlePrefix(row.resource.category ?? row.service?.category ?? null);
  return {
    summary: `${prefix}${row.service?.name ?? 'Booking'} — ${who}`,
    description: lines.join('\n'),
    startAt: row.startAt,
    endAt: row.endAt,
    timezone,
    privateProps: {
      [CALENDAR_PRIVATE_BOOKING_ID]: row.id,
      [CALENDAR_PRIVATE_RESOURCE_ID]: row.resourceId,
      ...(row.comboGroupId !== null && { [CALENDAR_PRIVATE_COMBO_GROUP_ID]: row.comboGroupId }),
    },
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createBookingService(deps: BookingServiceDeps) {
  const {
    calendarService,
    calendarProvider,
    reminders,
    calendarSync,
    engagement,
    outboundWebhooks,
    logger,
    now,
  } = deps;

  /** Best-effort retry scheduling for a PENDING_SYNC booking (Redis outage → logged). */
  async function scheduleSyncRetry(
    tenantId: string,
    bookingId: string,
    correlationId: string,
  ): Promise<void> {
    if (calendarSync === undefined) return;
    try {
      await calendarSync.enqueue({ tenantId, bookingId, correlationId });
    } catch (err: unknown) {
      logger.error({ err, tenantId, bookingId, correlationId }, 'calendar sync enqueue failed');
    }
  }

  function eventFor(row: BookingWithRelations, timezone: string): CalendarEventInput {
    return calendarEventFor(row, timezone);
  }

  async function setSync(
    tenantId: string,
    bookingId: string,
    status: CalendarSyncStatus,
    externalCalendarEventId?: string | null,
  ): Promise<void> {
    await withTenantContext(tenantId, (tx) =>
      tx.booking.update({
        where: { id: bookingId },
        data: {
          calendarSyncStatus: status,
          ...(externalCalendarEventId !== undefined && { externalCalendarEventId }),
        },
      }),
    );
  }

  /** Best-effort: never rolls back a confirmed DB booking. */
  async function syncCreate(
    tenantId: string,
    row: BookingWithRelations,
    timezone: string,
    correlationId: string,
  ): Promise<boolean> {
    if (row.calendarSyncStatus === 'NOT_CONNECTED') return false;
    try {
      const eventId = await calendarService.withValidGoogleAccessToken(
        tenantId,
        async (token, connection) => {
          const calendarId = row.resource.googleCalendarId ?? connection.calendarId;
          const { eventId: id } = await calendarProvider.createEvent(
            token,
            calendarId,
            eventFor(row, timezone),
          );
          return id;
        },
      );
      await setSync(tenantId, row.id, 'SYNCED', eventId);
      return true;
    } catch (err: unknown) {
      logger.warn(
        { err, tenantId, bookingId: row.id, correlationId },
        'calendar event create failed; booking kept as PENDING_SYNC',
      );
      await setSync(tenantId, row.id, 'PENDING_SYNC');
      await scheduleSyncRetry(tenantId, row.id, correlationId);
      return false;
    }
  }

  async function syncMove(
    tenantId: string,
    before: BookingWithRelations,
    after: BookingWithRelations,
    timezone: string,
    correlationId: string,
  ): Promise<boolean> {
    if (after.calendarSyncStatus === 'NOT_CONNECTED') return false;
    if (before.externalCalendarEventId === null) {
      return syncCreate(tenantId, after, timezone, correlationId);
    }
    const oldEventId = before.externalCalendarEventId;
    try {
      const eventId = await calendarService.withValidGoogleAccessToken(
        tenantId,
        async (token, connection) => {
          const oldCalendar = before.resource.googleCalendarId ?? connection.calendarId;
          const newCalendar = after.resource.googleCalendarId ?? connection.calendarId;
          if (oldCalendar === newCalendar) {
            await calendarProvider.updateEvent(
              token,
              newCalendar,
              oldEventId,
              eventFor(after, timezone),
            );
            return oldEventId;
          }
          await calendarProvider.deleteEvent(token, oldCalendar, oldEventId);
          const created = await calendarProvider.createEvent(
            token,
            newCalendar,
            eventFor(after, timezone),
          );
          return created.eventId;
        },
      );
      await setSync(tenantId, after.id, 'SYNCED', eventId);
      return true;
    } catch (err: unknown) {
      logger.warn(
        { err, tenantId, bookingId: after.id, correlationId },
        'calendar event update failed; booking marked PENDING_SYNC',
      );
      await setSync(tenantId, after.id, 'PENDING_SYNC');
      await scheduleSyncRetry(tenantId, after.id, correlationId);
      return false;
    }
  }

  async function syncDelete(
    tenantId: string,
    row: BookingWithRelations,
    correlationId: string,
  ): Promise<void> {
    const eventId = row.externalCalendarEventId;
    if (eventId === null) return;
    try {
      await calendarService.withValidGoogleAccessToken(tenantId, async (token, connection) => {
        await calendarProvider.deleteEvent(
          token,
          row.resource.googleCalendarId ?? connection.calendarId,
          eventId,
        );
      });
      await setSync(tenantId, row.id, 'NOT_CONNECTED', null);
    } catch (err: unknown) {
      logger.warn(
        { err, tenantId, bookingId: row.id, correlationId },
        'calendar event delete failed; booking marked PENDING_SYNC',
      );
      await setSync(tenantId, row.id, 'PENDING_SYNC');
    }
  }

  async function scheduleReminders(
    tenantId: string,
    row: { id: string; startAt: Date },
    correlationId: string,
  ): Promise<void> {
    try {
      await reminders.schedule(
        { tenantId, bookingId: row.id, startAt: row.startAt },
        correlationId,
      );
    } catch (err: unknown) {
      // A Redis outage must not undo a confirmed booking; surfaced for alerting.
      logger.error(
        { err, tenantId, bookingId: row.id, correlationId },
        'reminder scheduling failed',
      );
    }
  }

  /**
   * Best-effort, after commit: (re)schedule the Review Booster at `endAt + 2h`
   * and drop the conversation's pending Smart Follow-Up (the customer booked).
   * The worker re-checks everything at fire time.
   */
  async function scheduleEngagement(
    tenantId: string,
    row: { id: string; endAt: Date; conversationId: string | null },
    correlationId: string,
  ): Promise<void> {
    if (engagement === undefined) return;
    try {
      await engagement.scheduleReview(
        { tenantId, bookingId: row.id, endAt: row.endAt },
        correlationId,
      );
      if (row.conversationId !== null) await engagement.cancelFollowUp(row.conversationId);
    } catch (err: unknown) {
      logger.error(
        { err, tenantId, bookingId: row.id, correlationId },
        'engagement scheduling failed',
      );
    }
  }

  async function cancelEngagement(tenantId: string, bookingId: string, correlationId: string) {
    if (engagement === undefined) return;
    try {
      await engagement.cancelReview(bookingId);
    } catch (err: unknown) {
      // A stale review job re-checks the booking status at fire time and is dropped.
      logger.error({ err, tenantId, bookingId, correlationId }, 'review cancellation failed');
    }
  }

  async function cancelReminders(tenantId: string, bookingId: string, correlationId: string) {
    try {
      await reminders.cancel(bookingId);
    } catch (err: unknown) {
      // A stale reminder re-checks the booking status at fire time and is dropped.
      logger.error({ err, tenantId, bookingId, correlationId }, 'reminder cancellation failed');
    }
  }

  /** Best-effort, after commit: a Redis outage never undoes a booking change. */
  async function emitWebhook(
    tenantId: string,
    event: 'booking.created' | 'booking.rescheduled' | 'booking.cancelled',
    webhookUrl: string | null,
    booking: BookingDto,
    correlationId: string,
  ): Promise<void> {
    if (outboundWebhooks === undefined || webhookUrl === null) return;
    try {
      const deliveryId = await outboundWebhooks.enqueue({
        tenantId,
        event,
        booking,
        correlationId,
      });
      logger.info(
        { tenantId, bookingId: booking.id, deliveryId, event, correlationId },
        'outbound webhook enqueued',
      );
    } catch (err: unknown) {
      logger.error(
        { err, tenantId, bookingId: booking.id, event, correlationId },
        'outbound webhook enqueue failed',
      );
    }
  }

  async function reload(tenantId: string, id: string): Promise<BookingWithRelations> {
    return withTenantContext(tenantId, (tx) =>
      tx.booking.findUniqueOrThrow({ where: { id }, include: BOOKING_INCLUDE }),
    );
  }

  return {
    async list(tenantId: string, query: ListBookingsQuery): Promise<BookingPage> {
      const cursor = query.cursor === undefined ? null : decodeBookingCursor(query.cursor);
      const rows = await withTenantContext(tenantId, (tx) =>
        tx.booking.findMany({
          where: {
            tenantId,
            ...(query.status !== undefined && { status: query.status }),
            ...((query.from !== undefined || query.to !== undefined) && {
              startAt: {
                ...(query.from !== undefined && { gte: new Date(query.from) }),
                ...(query.to !== undefined && { lt: new Date(query.to) }),
              },
            }),
            ...(cursor !== null && {
              OR:
                query.order === 'asc'
                  ? [
                      { startAt: { gt: cursor.startAt } },
                      { startAt: cursor.startAt, id: { gt: cursor.id } },
                    ]
                  : [
                      { startAt: { lt: cursor.startAt } },
                      { startAt: cursor.startAt, id: { lt: cursor.id } },
                    ],
            }),
          },
          orderBy: [{ startAt: query.order }, { id: query.order }],
          take: query.limit + 1,
          include: BOOKING_INCLUDE,
        }),
      );
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toBookingDto),
        nextCursor:
          rows.length > query.limit && last !== undefined ? encodeBookingCursor(last) : null,
      };
    },

    async get(tenantId: string, id: string, actor: BookingActor): Promise<BookingDto> {
      const row = await withTenantContext(tenantId, (tx) =>
        findOwnBooking(tx, tenantId, id, actor),
      );
      return toBookingDto(row);
    },

    /**
     * Failure-first flow: (1) context + Google FreeBusy outside any TX,
     * (2) one short TX under a per-tenant advisory lock (idempotency, buffer-aware
     * conflict check, insert — the GiST exclusion constraint is the final guard),
     * (3) best-effort calendar sync + reminders outside the TX.
     */
    async create(
      tenantId: string,
      input: CreateBookingInput,
      actor: BookingActor,
      correlationId: string,
    ): Promise<BookingResult> {
      const ctx = await withTenantContext(tenantId, (tx) =>
        loadBookingContext(tx, tenantId, input.serviceId),
      );
      const plan = planInterval(ctx, input, input, actor, now());
      const quantity = input.quantity ?? 1;
      const candidates = candidateResources(ctx, plan, input.resourceId);
      const google = await loadCalendarBlocks(calendarService, logger, {
        tenantId,
        resources: ctx.resources,
        window: widen(plan.interval, ctx.settings.bufferMinutes),
        timezone: ctx.timezone,
        correlationId,
      });
      const connected = (await calendarService.getActiveConnection(tenantId)) !== null;

      let outcome: { row: BookingWithRelations; created: boolean };
      try {
        outcome = await withTenantContext(tenantId, async (tx) => {
          await lockTenantBookings(tx, tenantId);
          const existing = await tx.booking.findUnique({
            where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: input.idempotencyKey } },
            include: BOOKING_INCLUDE,
          });
          if (existing !== null) return { row: existing, created: false };

          // Resolved first (rolled back with the TX on any rejection below).
          const { contactId, resolution } = await resolveContact(tx, tenantId, actor, {
            name: input.customerName,
            phone: input.customerPhone,
            email: input.customerEmail,
            attendee: input.attendee,
          });

          // A booking for someone else may sit next to the requester's own one
          // (e.g. two chairs at 10:00); slot conflicts still apply below.
          if (actor.kind === 'AI' && !resolution.onBehalf) {
            const duplicate = await findOverlappingActiveBooking(
              tx,
              tenantId,
              actor.contactId,
              plan.interval,
            );
            if (duplicate !== null) throw duplicate;
          }

          const db = await loadDbBusy(
            tx,
            tenantId,
            ctx.resources.map((r) => r.id),
            widen(plan.interval, ctx.settings.bufferMinutes),
          );
          const resource = pickFreeResource(
            candidates,
            plan.interval,
            allocationOf(ctx, db, google),
            plan.mode === 'MULTI_DAY' ? 0 : ctx.settings.bufferMinutes,
            quantity,
          );
          if (resource === null) throw slotUnavailable();

          const notes =
            resolution.attendee !== null
              ? friendNotes(resolution.attendee, input.notes)
              : (input.notes ?? null);
          const row = await tx.booking.create({
            data: {
              tenantId,
              contactId,
              conversationId: actor.kind === 'AI' ? actor.conversationId : null,
              serviceId: ctx.service.id,
              resourceId: resource.id,
              bookingMode: plan.mode,
              status: 'CONFIRMED',
              startAt: plan.interval.start,
              endAt: plan.interval.end,
              partySize: plan.mode === 'TABLE' ? (input.partySize ?? 1) : null,
              adultsCount: plan.mode === 'MULTI_DAY' ? stayAdults(input) : null,
              childrenCount: plan.mode === 'MULTI_DAY' ? (input.childrenCount ?? 0) : null,
              quantity,
              estimatedValueMinor: plan.estimatedValueMinor,
              currency: ctx.service.currency,
              // "After-hours booking" = captured while the business was closed
              // (creation time), not an appointment outside working hours.
              isAfterHoursBooking: isAfterHours(now(), ctx.timezone, ctx.settings.businessHours, {
                is24x7: ctx.settings.is24x7,
              }),
              bookedBy: actor.kind,
              calendarSyncStatus: connected ? 'PENDING_SYNC' : 'NOT_CONNECTED',
              idempotencyKey: input.idempotencyKey,
              notes,
            },
            include: BOOKING_INCLUDE,
          });
          await writeAudit(tx, {
            tenantId,
            actorUserId: actor.kind === 'HUMAN' ? actor.userId : null,
            action: 'booking.created',
            resourceType: 'booking',
            resourceId: row.id,
            metadata: {
              mode: plan.mode,
              bookedBy: actor.kind,
              resourceId: resource.id,
              quantity,
              startAt: row.startAt.toISOString(),
            },
            correlationId,
          });
          return { row, created: true };
        });
      } catch (err: unknown) {
        throw mapConstraintError(err);
      }

      let calendarSynced = outcome.row.calendarSyncStatus === 'SYNCED';
      if (outcome.created) {
        calendarSynced = await syncCreate(tenantId, outcome.row, ctx.timezone, correlationId);
        await scheduleReminders(tenantId, outcome.row, correlationId);
        await scheduleEngagement(tenantId, outcome.row, correlationId);
      }
      const final = outcome.created ? await reload(tenantId, outcome.row.id) : outcome.row;
      const booking = toBookingDto(final);
      if (outcome.created) {
        await emitWebhook(
          tenantId,
          'booking.created',
          ctx.settings.bookingWebhookUrl,
          booking,
          correlationId,
        );
      }
      return {
        booking,
        priceStatus: ctx.service.priceStatus,
        created: outcome.created,
        calendarSynced,
        businessAddress: ctx.settings.businessAddress,
        googleMapsUrl: ctx.settings.googleMapsUrl,
        depositPaymentUrl: ctx.settings.depositPaymentUrl,
      };
    },

    async reschedule(
      tenantId: string,
      bookingId: string,
      input: RescheduleBookingInput,
      actor: BookingActor,
      correlationId: string,
    ): Promise<BookingResult> {
      const before = await withTenantContext(tenantId, (tx) =>
        findOwnBooking(tx, tenantId, bookingId, actor),
      );
      if (before.status !== 'CONFIRMED') {
        throw new AppError('CONFLICT', 'Only confirmed bookings can be rescheduled');
      }
      if (actor.kind === 'AI' && before.comboGroupId !== null) throw new ComboRescheduleError();
      const serviceId = before.serviceId;
      if (serviceId === null) {
        throw new AppError('CONFLICT', 'This booking has no active service to reschedule');
      }
      const ctx = await withTenantContext(tenantId, (tx) =>
        loadBookingContext(tx, tenantId, serviceId),
      );
      const isMultiDay = before.bookingMode === 'MULTI_DAY';
      if (isMultiDay !== (input.checkInDate !== undefined)) {
        throw new AppError(
          'VALIDATION_ERROR',
          isMultiDay ? 'Provide checkInDate and checkOutDate' : 'Provide startAt',
        );
      }
      const plan = planInterval(
        { ...ctx, settings: { ...ctx.settings, bookingMode: before.bookingMode } },
        input,
        {
          ...(before.partySize !== null && { partySize: before.partySize }),
          ...(before.adultsCount !== null && { adultsCount: before.adultsCount }),
          ...(before.childrenCount !== null && { childrenCount: before.childrenCount }),
          quantity: before.quantity,
        },
        actor,
        now(),
      );
      const candidates = candidateResources(ctx, plan, input.resourceId, before.resourceId);
      // The booking's own synced event is recognised (private props / stored
      // event id) and skipped; its DB row is excluded below.
      const google = await loadCalendarBlocks(calendarService, logger, {
        tenantId,
        resources: ctx.resources,
        window: widen(plan.interval, ctx.settings.bufferMinutes),
        timezone: ctx.timezone,
        correlationId,
      });

      let after: BookingWithRelations;
      try {
        after = await withTenantContext(tenantId, async (tx) => {
          await lockTenantBookings(tx, tenantId);
          const current = await findOwnBooking(tx, tenantId, bookingId, actor);
          if (current.status !== 'CONFIRMED') {
            throw new AppError('CONFLICT', 'Only confirmed bookings can be rescheduled');
          }
          if (actor.kind === 'AI') {
            const duplicate = await findOverlappingActiveBooking(
              tx,
              tenantId,
              actor.contactId,
              plan.interval,
              bookingId,
            );
            if (duplicate !== null) throw duplicate;
          }
          const db = await loadDbBusy(
            tx,
            tenantId,
            ctx.resources.map((r) => r.id),
            widen(plan.interval, ctx.settings.bufferMinutes),
            bookingId,
          );
          const resource = pickFreeResource(
            candidates,
            plan.interval,
            allocationOf(ctx, db, google),
            plan.mode === 'MULTI_DAY' ? 0 : ctx.settings.bufferMinutes,
            current.quantity,
          );
          if (resource === null) throw slotUnavailable();
          const updated = await tx.booking.update({
            where: { id: bookingId },
            data: {
              startAt: plan.interval.start,
              endAt: plan.interval.end,
              resourceId: resource.id,
              estimatedValueMinor: plan.estimatedValueMinor,
              ...(current.calendarSyncStatus === 'SYNCED' && {
                calendarSyncStatus: 'PENDING_SYNC',
              }),
            },
            include: BOOKING_INCLUDE,
          });
          await writeAudit(tx, {
            tenantId,
            actorUserId: actor.kind === 'HUMAN' ? actor.userId : null,
            action: 'booking.rescheduled',
            resourceType: 'booking',
            resourceId: bookingId,
            metadata: {
              from: current.startAt.toISOString(),
              to: updated.startAt.toISOString(),
              resourceId: resource.id,
              by: actor.kind,
            },
            correlationId,
          });
          return updated;
        });
      } catch (err: unknown) {
        throw mapConstraintError(err);
      }

      const calendarSynced = await syncMove(tenantId, before, after, ctx.timezone, correlationId);
      await scheduleReminders(tenantId, after, correlationId);
      await scheduleEngagement(tenantId, after, correlationId);
      const booking = toBookingDto(await reload(tenantId, bookingId));
      await emitWebhook(
        tenantId,
        'booking.rescheduled',
        ctx.settings.bookingWebhookUrl,
        booking,
        correlationId,
      );
      return {
        booking,
        priceStatus: ctx.service.priceStatus,
        created: false,
        calendarSynced,
        businessAddress: ctx.settings.businessAddress,
        googleMapsUrl: ctx.settings.googleMapsUrl,
        depositPaymentUrl: ctx.settings.depositPaymentUrl,
      };
    },

    /**
     * Idempotent: cancelling a cancelled booking returns it unchanged. An AI
     * cancel of one combo leg cancels the whole combo (the chain is only
     * bookable as a unit); staff may cancel single legs.
     */
    async cancel(
      tenantId: string,
      bookingId: string,
      actor: BookingActor,
      reason: string | undefined,
      correlationId: string,
    ): Promise<BookingDto> {
      const { changedRows, requested, webhookUrl } = await withTenantContext(
        tenantId,
        async (tx) => {
          await lockTenantBookings(tx, tenantId);
          const current = await findOwnBooking(tx, tenantId, bookingId, actor);
          const targets =
            actor.kind === 'AI' && current.comboGroupId !== null
              ? await tx.booking.findMany({
                  where: {
                    tenantId,
                    comboGroupId: current.comboGroupId,
                    contactId: actor.contactId,
                    status: { not: 'CANCELLED' },
                  },
                  include: BOOKING_INCLUDE,
                  orderBy: { comboPosition: 'asc' },
                })
              : current.status === 'CANCELLED'
                ? []
                : [current];
          if (targets.length === 0) {
            return { changedRows: [], requested: current, webhookUrl: null };
          }
          // cancel() skips loadBookingContext: read the webhook target here.
          const config = await tx.aiConfig.findUnique({
            where: { tenantId },
            select: { bookingWebhookUrl: true },
          });
          const updated: BookingWithRelations[] = [];
          for (const target of targets) {
            // CANCELLED rows fall outside the partial GiST constraint: the slot frees immediately.
            updated.push(
              await tx.booking.update({
                where: { id: target.id },
                data: { status: 'CANCELLED' },
                include: BOOKING_INCLUDE,
              }),
            );
            await writeAudit(tx, {
              tenantId,
              actorUserId: actor.kind === 'HUMAN' ? actor.userId : null,
              action: 'booking.cancelled',
              resourceType: 'booking',
              resourceId: target.id,
              metadata: {
                by: actor.kind,
                ...(reason !== undefined && { reason }),
                ...(target.comboGroupId !== null && { comboGroupId: target.comboGroupId }),
              },
              correlationId,
            });
          }
          return {
            changedRows: updated,
            requested: updated.find((r) => r.id === bookingId) ?? current,
            webhookUrl: config?.bookingWebhookUrl ?? null,
          };
        },
      );
      if (changedRows.length === 0) return toBookingDto(requested);
      for (const row of changedRows) {
        await cancelReminders(tenantId, row.id, correlationId);
        await cancelEngagement(tenantId, row.id, correlationId);
        await syncDelete(tenantId, row, correlationId);
        const booking = toBookingDto(await reload(tenantId, row.id));
        await emitWebhook(tenantId, 'booking.cancelled', webhookUrl, booking, correlationId);
      }
      return toBookingDto(await reload(tenantId, bookingId));
    },

    /**
     * Sequential combo (2–3 services back-to-back, zero gap): plan + calendar
     * blocks outside any TX, then ONE short TX under the tenant advisory lock
     * and sorted resource row locks re-checks every leg against Postgres and
     * inserts all legs — any conflict (engine, GiST, unit trigger) rolls back
     * every leg. Google sync runs per leg after commit: a failed leg stays
     * CONFIRMED + PENDING_SYNC (retried by the calendar-sync queue) and never
     * undoes the others.
     */
    async createCombo(
      tenantId: string,
      input: CreateComboInput,
      actor: BookingActor,
      correlationId: string,
    ): Promise<ComboResult> {
      const ctx = await withTenantContext(tenantId, (tx) =>
        loadComboContext(tx, tenantId, input.serviceIds),
      );
      if (ctx.settings.bookingMode === 'MULTI_DAY') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Combo bookings are only available for appointments and table reservations',
        );
      }
      const quantity = input.quantity ?? 1;
      const totalMinutes = ctx.services.reduce((sum, svc) => sum + svc.durationMinutes, 0);
      const chain = {
        start: input.startAt,
        end: new Date(input.startAt.getTime() + totalMinutes * MINUTE_MS),
      };
      const leadMs = actor.kind === 'AI' ? DEFAULT_MIN_LEAD_MINUTES * MINUTE_MS : 0;
      if (chain.start.getTime() < now().getTime() + leadMs) {
        throw new AppError('VALIDATION_ERROR', 'This time is in the past or too soon', {
          fieldErrors: { startAt: ['Choose a later time'] },
        });
      }
      assertWithinWorkingHours(ctx, chain);
      const window = widen(chain, ctx.settings.bufferMinutes);
      const google = await loadCalendarBlocks(calendarService, logger, {
        tenantId,
        resources: ctx.resources,
        window,
        timezone: ctx.timezone,
        correlationId,
      });
      const connected = (await calendarService.getActiveConnection(tenantId)) !== null;
      const mode: BookingMode = ctx.settings.bookingMode === 'TABLE' ? 'TABLE' : 'HOURLY';
      const legKey = (i: number) => `${input.idempotencyKey}:leg${String(i + 1)}`;

      let outcome: { rows: BookingWithRelations[]; created: boolean };
      try {
        outcome = await withTenantContext(tenantId, async (tx) => {
          await lockTenantBookings(tx, tenantId);
          const existing = await tx.booking.findMany({
            where: {
              tenantId,
              idempotencyKey: { in: ctx.services.map((_, i) => legKey(i)) },
            },
            include: BOOKING_INCLUDE,
            orderBy: { comboPosition: 'asc' },
          });
          if (existing.length > 0) return { rows: existing, created: false };

          const { contactId, resolution } = await resolveContact(tx, tenantId, actor, {
            name: input.customerName,
            phone: input.customerPhone,
            email: input.customerEmail,
            attendee: input.attendee,
          });
          if (actor.kind === 'AI' && !resolution.onBehalf) {
            const duplicate = await findOverlappingActiveBooking(
              tx,
              tenantId,
              actor.contactId,
              chain,
            );
            if (duplicate !== null) throw duplicate;
          }
          const db = await loadDbBusy(
            tx,
            tenantId,
            ctx.resources.map((r) => r.id),
            window,
          );
          const allocation = allocationOf(ctx, db, google);
          const planned = computeComboAvailability({
            date: toLocalDate(chain.start, ctx.timezone),
            timezone: ctx.timezone,
            businessHours: ctx.settings.businessHours,
            is24x7: ctx.settings.is24x7,
            bufferMinutes: ctx.settings.bufferMinutes,
            now: now(),
            minLeadMinutes: actor.kind === 'AI' ? DEFAULT_MIN_LEAD_MINUTES : 0,
            legs: ctx.services.map((svc, i) => {
              const requested = input.legResourceIds?.[i];
              return {
                serviceId: svc.id,
                durationMinutes: svc.durationMinutes,
                serviceCategoryKey: svc.categoryKey,
                ...(requested !== undefined && { requestedResourceId: requested }),
              };
            }),
            resources: ctx.resources.map(toAvailabilityResource),
            busyIntervalsByResource: allocation.busy,
            categoryPools: allocation.pools,
            quantity,
            ...(mode === 'TABLE' && { partySize: input.partySize ?? 1 }),
            onlyStart: chain.start,
          }).combos[0];
          if (planned === undefined) throw slotUnavailable();
          await lockResourcesForUpdate(
            tx,
            planned.legs.map((l) => l.resourceId),
          );

          const comboGroupId = randomUUID();
          const notes =
            resolution.attendee !== null
              ? friendNotes(resolution.attendee, input.notes)
              : (input.notes ?? null);
          const afterHours = isAfterHours(now(), ctx.timezone, ctx.settings.businessHours, {
            is24x7: ctx.settings.is24x7,
          });
          const rows: BookingWithRelations[] = [];
          for (const [i, leg] of planned.legs.entries()) {
            const svc = ctx.services[i];
            if (svc === undefined) throw new Error('combo leg without a service');
            rows.push(
              await tx.booking.create({
                data: {
                  tenantId,
                  contactId,
                  conversationId: actor.kind === 'AI' ? actor.conversationId : null,
                  serviceId: svc.id,
                  resourceId: leg.resourceId,
                  bookingMode: mode,
                  status: 'CONFIRMED',
                  startAt: new Date(leg.startAt),
                  endAt: new Date(leg.endAt),
                  partySize: mode === 'TABLE' ? (input.partySize ?? 1) : null,
                  quantity,
                  comboGroupId,
                  comboPosition: i + 1,
                  estimatedValueMinor: svc.priceMinor * quantity,
                  currency: svc.currency,
                  isAfterHoursBooking: afterHours,
                  bookedBy: actor.kind,
                  calendarSyncStatus: connected ? 'PENDING_SYNC' : 'NOT_CONNECTED',
                  idempotencyKey: legKey(i),
                  notes,
                },
                include: BOOKING_INCLUDE,
              }),
            );
          }
          await writeAudit(tx, {
            tenantId,
            actorUserId: actor.kind === 'HUMAN' ? actor.userId : null,
            action: 'booking.combo_created',
            resourceType: 'booking_combo',
            resourceId: comboGroupId,
            metadata: {
              comboGroupId,
              bookedBy: actor.kind,
              legs: rows.map((r) => ({ bookingId: r.id, resourceId: r.resourceId })),
              quantity,
              startAt: chain.start.toISOString(),
            },
            correlationId,
          });
          return { rows, created: true };
        });
      } catch (err: unknown) {
        throw mapConstraintError(err);
      }

      const synced: boolean[] = [];
      for (const row of outcome.rows) {
        if (outcome.created) {
          synced.push(await syncCreate(tenantId, row, ctx.timezone, correlationId));
          await scheduleReminders(tenantId, row, correlationId);
        } else {
          synced.push(row.calendarSyncStatus === 'SYNCED');
        }
      }
      const last = outcome.rows.at(-1);
      // One Review Booster per visit: after the final leg.
      if (outcome.created && last !== undefined) {
        await scheduleEngagement(tenantId, last, correlationId);
      }
      const legs: BookingDto[] = [];
      for (const row of outcome.rows) {
        const booking = outcome.created
          ? toBookingDto(await reload(tenantId, row.id))
          : toBookingDto(row);
        legs.push(booking);
        if (outcome.created) {
          await emitWebhook(
            tenantId,
            'booking.created',
            ctx.settings.bookingWebhookUrl,
            booking,
            correlationId,
          );
        }
      }
      const comboGroupId = legs[0]?.comboGroupId;
      if (comboGroupId === undefined || comboGroupId === null) {
        throw new Error('combo legs without a group id');
      }
      return {
        comboGroupId,
        legs,
        created: outcome.created,
        calendarSynced: synced,
        totalValueMinor: totalQuotablePrice(ctx.services, quantity),
        hasUnsetPrice: ctx.services.some((svc) => svc.priceStatus === 'UNSET'),
        businessAddress: ctx.settings.businessAddress,
        googleMapsUrl: ctx.settings.googleMapsUrl,
        depositPaymentUrl: ctx.settings.depositPaymentUrl,
      };
    },
  };
}

export type BookingService = ReturnType<typeof createBookingService>;
