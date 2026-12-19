import { randomUUID } from 'node:crypto';
import {
  type BookingResourceRow,
  type Prisma,
  isExclusionViolation,
  withTenantContext,
} from '@stratosfera/db';
import {
  AppError,
  type BookingDto,
  type BookingMode,
  type BookingPage,
  BookingSchema,
  type CalendarSyncStatus,
  DEFAULT_MIN_LEAD_MINUTES,
  type ListBookingsQuery,
  type TimeInterval,
  computeStay,
  eligibleResources,
  isAfterHours,
  isIntervalFree,
  isWithinBusinessHours,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import type { CalendarEventInput, CalendarProvider } from '../calendar/calendar-provider';
import { writeAudit } from '../shared/audit';
import {
  type BookingContext,
  loadBookingContext,
  loadDbBusy,
  loadGoogleBusy,
  mergeBusy,
  toAvailabilityResource,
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
import { DuplicateBookingError, multiDayRejection, slotUnavailable } from './booking-errors';
import type { EngagementScheduler } from '../engagement/engagement-queue';
import type { ReminderScheduler } from './reminder-queue';
import type { OutboundWebhookScheduler } from '../webhooks/outbound-webhook-queue';

type Tx = Prisma.TransactionClient;

const MINUTE_MS = 60_000;
const NO_OVERLAP_CONSTRAINT = 'bookings_no_overlap_confirmed';

const BOOKING_INCLUDE = {
  service: { select: { name: true } },
  resource: { select: { name: true, kind: true, googleCalendarId: true } },
  contact: { select: { displayName: true, phone: true, email: true } },
} as const;
type BookingWithRelations = Prisma.BookingGetPayload<{ include: typeof BOOKING_INCLUDE }>;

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
  customerName: string;
  customerPhone?: string;
  /** Normalized (lowercase) email for reminders / Review Booster. */
  customerEmail?: string;
  /** AI only: booking made by the customer for someone else. */
  attendee?: Attendee;
  notes?: string;
  idempotencyKey: string;
}

export interface RescheduleBookingInput extends BookingTime {
  resourceId?: string;
}

export interface BookingResult {
  booking: BookingDto;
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
      estimatedValueMinor: stay.nightsCount * ctx.service.priceMinor,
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
  if (
    !isWithinBusinessHours(interval, ctx.timezone, ctx.settings.businessHours, {
      is24x7: ctx.settings.is24x7,
    })
  ) {
    throw slotUnavailable('This time is outside working hours');
  }
  const mode: BookingMode = ctx.settings.bookingMode === 'TABLE' ? 'TABLE' : 'HOURLY';
  return {
    mode,
    interval,
    estimatedValueMinor: ctx.service.priceMinor,
    guests: mode === 'TABLE' ? (guests.partySize ?? 1) : undefined,
  };
}

/** Candidate resources, best fit first; `preferredId` first when it qualifies. */
function candidateResources(
  ctx: BookingContext,
  plan: PlannedInterval,
  requestedId: string | undefined,
  preferredId?: string,
): BookingResourceRow[] {
  let pool = ctx.resources;
  if (plan.mode === 'MULTI_DAY') pool = pool.filter((r) => r.kind === 'ROOM');
  if (requestedId !== undefined) {
    const requested = ctx.resources.find((r) => r.id === requestedId);
    if (requested === undefined) throw new AppError('NOT_FOUND', 'Resource not found');
    pool = [requested];
  }
  const fitting = eligibleResources(pool.map(toAvailabilityResource), plan.guests);
  const byId = new Map(pool.map((r) => [r.id, r]));
  const ordered = fitting.flatMap((r) => {
    const row = byId.get(r.id);
    return row === undefined ? [] : [row];
  });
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

function pickFreeResource(
  candidates: readonly BookingResourceRow[],
  interval: TimeInterval,
  busy: ReadonlyMap<string, readonly TimeInterval[]>,
  bufferMinutes: number,
): BookingResourceRow | null {
  return (
    candidates.find((r) => isIntervalFree(interval, busy.get(r.id) ?? [], bufferMinutes)) ?? null
  );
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

async function lockTenantBookings(tx: Tx, tenantId: string): Promise<void> {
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
  return isExclusionViolation(err, NO_OVERLAP_CONSTRAINT) ? slotUnavailable() : err;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createBookingService(deps: BookingServiceDeps) {
  const {
    calendarService,
    calendarProvider,
    reminders,
    engagement,
    outboundWebhooks,
    logger,
    now,
  } = deps;

  function eventFor(row: BookingWithRelations, timezone: string): CalendarEventInput {
    const who = row.contact.displayName ?? 'Customer';
    const lines = [
      `Customer: ${who}`,
      ...(row.contact.phone === null ? [] : [`Phone: ${row.contact.phone}`]),
      ...(row.partySize === null ? [] : [`Guests: ${String(row.partySize)}`]),
      ...(row.notes === null ? [] : [`Notes: ${row.notes}`]),
      `Booked via Stratosfera (${row.id})`,
    ];
    return {
      summary: `${row.service?.name ?? 'Booking'} — ${who}`,
      description: lines.join('\n'),
      startAt: row.startAt,
      endAt: row.endAt,
      timezone,
    };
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
      const candidates = candidateResources(ctx, plan, input.resourceId);
      const google = await loadGoogleBusy(calendarService, logger, {
        tenantId,
        resources: candidates,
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
            candidates.map((r) => r.id),
            widen(plan.interval, ctx.settings.bufferMinutes),
          );
          const resource = pickFreeResource(
            candidates,
            plan.interval,
            mergeBusy(db, google),
            plan.mode === 'MULTI_DAY' ? 0 : ctx.settings.bufferMinutes,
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
        },
        actor,
        now(),
      );
      const candidates = candidateResources(ctx, plan, input.resourceId, before.resourceId);
      const googleRaw = await loadGoogleBusy(calendarService, logger, {
        tenantId,
        resources: candidates,
        window: widen(plan.interval, ctx.settings.bufferMinutes),
        timezone: ctx.timezone,
        correlationId,
      });
      // The booking's own synced event shows up in FreeBusy: ignore exactly that block.
      const google = new Map(
        [...googleRaw].map(([id, list]) => [
          id,
          list.filter(
            (b) =>
              !(
                b.start.getTime() === before.startAt.getTime() &&
                b.end.getTime() === before.endAt.getTime()
              ),
          ),
        ]),
      );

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
            candidates.map((r) => r.id),
            widen(plan.interval, ctx.settings.bufferMinutes),
            bookingId,
          );
          const resource = pickFreeResource(
            candidates,
            plan.interval,
            mergeBusy(db, google),
            plan.mode === 'MULTI_DAY' ? 0 : ctx.settings.bufferMinutes,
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
        created: false,
        calendarSynced,
        businessAddress: ctx.settings.businessAddress,
        googleMapsUrl: ctx.settings.googleMapsUrl,
        depositPaymentUrl: ctx.settings.depositPaymentUrl,
      };
    },

    /** Idempotent: cancelling a cancelled booking returns it unchanged. */
    async cancel(
      tenantId: string,
      bookingId: string,
      actor: BookingActor,
      reason: string | undefined,
      correlationId: string,
    ): Promise<BookingDto> {
      const { row, changed, webhookUrl } = await withTenantContext(tenantId, async (tx) => {
        await lockTenantBookings(tx, tenantId);
        const current = await findOwnBooking(tx, tenantId, bookingId, actor);
        if (current.status === 'CANCELLED') {
          return { row: current, changed: false, webhookUrl: null };
        }
        // cancel() skips loadBookingContext: read the webhook target here.
        const config = await tx.aiConfig.findUnique({
          where: { tenantId },
          select: { bookingWebhookUrl: true },
        });
        // CANCELLED rows fall outside the partial GiST constraint: the slot frees immediately.
        const updated = await tx.booking.update({
          where: { id: bookingId },
          data: { status: 'CANCELLED' },
          include: BOOKING_INCLUDE,
        });
        await writeAudit(tx, {
          tenantId,
          actorUserId: actor.kind === 'HUMAN' ? actor.userId : null,
          action: 'booking.cancelled',
          resourceType: 'booking',
          resourceId: bookingId,
          metadata: { by: actor.kind, ...(reason !== undefined && { reason }) },
          correlationId,
        });
        return { row: updated, changed: true, webhookUrl: config?.bookingWebhookUrl ?? null };
      });
      if (!changed) return toBookingDto(row);
      await cancelReminders(tenantId, bookingId, correlationId);
      await cancelEngagement(tenantId, bookingId, correlationId);
      await syncDelete(tenantId, row, correlationId);
      const booking = toBookingDto(await reload(tenantId, bookingId));
      await emitWebhook(tenantId, 'booking.cancelled', webhookUrl, booking, correlationId);
      return booking;
    },
  };
}

export type BookingService = ReturnType<typeof createBookingService>;
