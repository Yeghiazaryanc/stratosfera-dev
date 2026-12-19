import { createHash } from 'node:crypto';
import {
  AppError,
  COMBO_MAX_LEGS,
  COMBO_MIN_LEGS,
  type ComboSlot,
  type BookingActionTelemetry,
  BookingActionTelemetrySchema,
  CustomerEmailSchema,
  CustomerPhoneSchema,
  LocalDateSchema,
  TimeOfDaySchema,
  addLocalDays,
  resolveLocalDateTime,
  toLocalDate,
  WAITLIST_TIME_NOTE_MAX_LENGTH,
  type HourlySlot,
  toLocalTime,
} from '@stratosfera/shared';
import { z } from 'zod';
import type { LlmToolDefinition, LlmToolResult, LlmToolset } from '../ai/llm-provider';
import { ALTERNATIVE_DAYS_SCAN, type AvailabilityService } from './availability.service';
import { type BookableService, totalQuotablePrice } from './booking-context';
import {
  CalendarUnavailableError,
  ComboRescheduleError,
  DuplicateBookingError,
} from './booking-errors';
import { MAX_SUGGESTED_SLOTS, suggestSlots } from './slot-suggestions';
import type { BookingActor, BookingResult, BookingService, ComboResult } from './booking.service';
import type { WaitlistService } from './waitlist.service';

const CheckAvailabilityArgs = z
  .object({
    serviceId: z.uuid(),
    date: LocalDateSchema.optional(),
    checkInDate: LocalDateSchema.optional(),
    checkOutDate: LocalDateSchema.optional(),
    partySize: z.number().int().min(1).max(1000).optional(),
    quantity: z.number().int().min(1).max(1000).optional(),
    preferredTime: TimeOfDaySchema.optional(),
    afterTime: TimeOfDaySchema.optional(),
    beforeTime: TimeOfDaySchema.optional(),
  })
  .refine(
    (a) => a.date !== undefined || (a.checkInDate !== undefined && a.checkOutDate !== undefined),
    {
      error: 'Provide date, or checkInDate and checkOutDate',
    },
  );

const BookAppointmentArgs = z
  .object({
    serviceId: z.uuid(),
    /** Tenant-local slot date + time (never UTC): converted on the server. */
    date: LocalDateSchema.optional(),
    time: TimeOfDaySchema.optional(),
    checkInDate: LocalDateSchema.optional(),
    checkOutDate: LocalDateSchema.optional(),
    resourceId: z.uuid().optional(),
    partySize: z.number().int().min(1).max(1000).optional(),
    adultsCount: z.number().int().min(1).max(1000).optional(),
    childrenCount: z.number().int().min(0).max(1000).optional(),
    quantity: z.number().int().min(1).max(1000).optional(),
    customerName: z.string().trim().min(1).max(120),
    customerPhone: CustomerPhoneSchema.optional(),
    customerEmail: CustomerEmailSchema.optional(),
    forSomeoneElse: z.boolean().optional(),
    attendeeName: z.string().trim().min(1).max(120).optional(),
    attendeePhone: CustomerPhoneSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .refine(
    (a) =>
      (a.date !== undefined && a.time !== undefined) ||
      (a.checkInDate !== undefined && a.checkOutDate !== undefined),
    { error: 'Provide date and time (tenant local), or checkInDate and checkOutDate' },
  )
  .refine((a) => a.forSomeoneElse !== true || a.attendeeName !== undefined, {
    error: 'attendeeName is required when forSomeoneElse is true',
    path: ['attendeeName'],
  });

/** Tools that read Google Calendar availability (the per-turn latch blocks them). */
const CALENDAR_DEPENDENT_TOOLS: ReadonlySet<string> = new Set([
  'check_availability',
  'book_appointment',
  'reschedule_appointment',
  'check_combo_availability',
  'book_combo_appointment',
]);

const ComboServiceIds = z
  .array(z.uuid())
  .min(COMBO_MIN_LEGS)
  .max(COMBO_MAX_LEGS, { error: `A combo has at most ${String(COMBO_MAX_LEGS)} services` });

const CheckComboArgs = z.object({
  serviceIds: ComboServiceIds,
  date: LocalDateSchema,
  quantity: z.number().int().min(1).max(1000).optional(),
  partySize: z.number().int().min(1).max(1000).optional(),
  preferredTime: TimeOfDaySchema.optional(),
  afterTime: TimeOfDaySchema.optional(),
  beforeTime: TimeOfDaySchema.optional(),
});

const BookComboArgs = z
  .object({
    serviceIds: ComboServiceIds,
    date: LocalDateSchema,
    /** Business-local start of the FIRST service. */
    time: TimeOfDaySchema,
    legResourceIds: z.array(z.uuid()).max(COMBO_MAX_LEGS).optional(),
    quantity: z.number().int().min(1).max(1000).optional(),
    partySize: z.number().int().min(1).max(1000).optional(),
    customerName: z.string().trim().min(1).max(120),
    customerPhone: CustomerPhoneSchema.optional(),
    customerEmail: CustomerEmailSchema.optional(),
    forSomeoneElse: z.boolean().optional(),
    attendeeName: z.string().trim().min(1).max(120).optional(),
    attendeePhone: CustomerPhoneSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .refine(
    (a) => a.legResourceIds === undefined || a.legResourceIds.length === a.serviceIds.length,
    {
      error: 'legResourceIds must have one id per service',
      path: ['legResourceIds'],
    },
  )
  .refine((a) => a.forSomeoneElse !== true || a.attendeeName !== undefined, {
    error: 'attendeeName is required when forSomeoneElse is true',
    path: ['attendeeName'],
  });

const JoinWaitlistArgs = z.object({
  serviceId: z.uuid().optional(),
  preferredDate: LocalDateSchema.optional(),
  preferredTimeNote: z.string().trim().min(1).max(WAITLIST_TIME_NOTE_MAX_LENGTH).optional(),
  customerName: z.string().trim().min(1).max(120),
  customerPhone: CustomerPhoneSchema.optional(),
  customerEmail: CustomerEmailSchema.optional(),
  notes: z.string().trim().max(1000).optional(),
});

const RescheduleArgs = z
  .object({
    bookingId: z.uuid(),
    /** Tenant-local new date + time (hourly / table). */
    newDate: LocalDateSchema.optional(),
    newTime: TimeOfDaySchema.optional(),
    /** New stay dates (multi-day). */
    newCheckInDate: LocalDateSchema.optional(),
    newCheckOutDate: LocalDateSchema.optional(),
  })
  .refine(
    (a) =>
      (a.newDate !== undefined && a.newTime !== undefined) ||
      (a.newCheckInDate !== undefined && a.newCheckOutDate !== undefined),
    { error: 'Provide newDate and newTime (tenant local), or newCheckInDate and newCheckOutDate' },
  );

const CancelArgs = z.object({ bookingId: z.uuid() });

export const BOOKING_TOOL_DEFINITIONS: readonly LlmToolDefinition[] = [
  {
    name: 'check_availability',
    description:
      'Find free booking slots for a service. Use `date` (YYYY-MM-DD, tenant local) for hourly/table bookings, or checkInDate + checkOutDate for multi-day stays. Returns at most 2 `suggestedSlots` to offer, plus `totalAvailableCount` / `moreAvailable`; call it again with preferredTime / afterTime / beforeTime to explore other times. Call this before suggesting times.',
    parameters: {
      type: 'object',
      properties: {
        serviceId: { type: 'string', description: 'Service id from the SERVICE CATALOG' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        checkInDate: { type: 'string', description: 'YYYY-MM-DD (multi-day only)' },
        checkOutDate: { type: 'string', description: 'YYYY-MM-DD (multi-day only)' },
        partySize: { type: 'integer', minimum: 1, description: 'Guests (table bookings)' },
        quantity: {
          type: 'integer',
          minimum: 1,
          description:
            'How many identical units the customer wants at once (e.g. 2 rooms, 2 tables, 2 massage beds side by side). Default 1.',
        },
        preferredTime: {
          type: 'string',
          description: 'HH:MM local time the customer asked for; returns the 2 closest free slots',
        },
        afterTime: {
          type: 'string',
          description: 'HH:MM local; only slots starting at or after this time (inclusive)',
        },
        beforeTime: {
          type: 'string',
          description: 'HH:MM local; only slots starting at or before this time (inclusive)',
        },
      },
      required: ['serviceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'book_appointment',
    description:
      'Create a confirmed booking once the customer agreed on the service, time and gave their name. Pass the exact `localDate` and `localTime` of a slot returned by check_availability as `date` and `time` (business local time — never convert to UTC), or checkInDate + checkOutDate for stays.',
    parameters: {
      type: 'object',
      properties: {
        serviceId: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD, business local date of the slot' },
        time: { type: 'string', description: 'HH:MM (24h), business local start time of the slot' },
        checkInDate: { type: 'string' },
        checkOutDate: { type: 'string' },
        resourceId: { type: 'string', description: 'Optional specialist/table/room id' },
        partySize: { type: 'integer', minimum: 1 },
        adultsCount: { type: 'integer', minimum: 1, description: 'Adults (multi-day stays)' },
        childrenCount: { type: 'integer', minimum: 0, description: 'Children (multi-day stays)' },
        quantity: {
          type: 'integer',
          minimum: 1,
          description: 'Identical units booked at once (same value as in check_availability)',
        },
        customerName: {
          type: 'string',
          description:
            'Name of the customer you are chatting with (the requester), even when they book for someone else',
        },
        customerPhone: {
          type: 'string',
          description:
            "The chatting customer's own phone / WhatsApp number, only if they shared it. Never put another person's phone here.",
        },
        customerEmail: {
          type: 'string',
          description: "The chatting customer's own email, only if they shared it",
        },
        forSomeoneElse: {
          type: 'boolean',
          description:
            'true when the customer books for another person (friend, family member, colleague, child). Then set attendeeName (and attendeePhone if given).',
        },
        attendeeName: {
          type: 'string',
          description: 'Name of the person who will attend (required when forSomeoneElse is true)',
        },
        attendeePhone: {
          type: 'string',
          description: "Attendee's phone, only if the customer shared it",
        },
        notes: {
          type: 'string',
          maxLength: 1000,
          description:
            'Optional booking notes: unanswered customer questions, insurance details, occasion, or a "[Friend / Referral: <referrer>]" tag for a customer referred by the owner / a specialist',
        },
      },
      required: ['serviceId', 'customerName'],
      additionalProperties: false,
    },
  },
  {
    name: 'reschedule_appointment',
    description:
      "Move one of this customer's upcoming bookings (ids are listed under UPCOMING BOOKINGS). Pass `newDate` + `newTime` in business local time (never UTC), or newCheckInDate + newCheckOutDate for stays.",
    parameters: {
      type: 'object',
      properties: {
        bookingId: { type: 'string' },
        newDate: { type: 'string', description: 'YYYY-MM-DD, business local date' },
        newTime: { type: 'string', description: 'HH:MM (24h), business local start time' },
        newCheckInDate: { type: 'string', description: 'YYYY-MM-DD (stays only)' },
        newCheckOutDate: { type: 'string', description: 'YYYY-MM-DD (stays only)' },
      },
      required: ['bookingId'],
      additionalProperties: false,
    },
  },
  {
    name: 'check_combo_availability',
    description:
      'Find back-to-back times for 2–3 DIFFERENT services in ONE visit on the same day (e.g. haircut then manicure), with no gap between them. `serviceIds` in the order the customer wants them. Returns at most 2 `suggestedCombos`; call again with preferredTime / afterTime / beforeTime for other times.',
    parameters: {
      type: 'object',
      properties: {
        serviceIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 2,
          maxItems: 3,
          description: 'Service ids from the SERVICE CATALOG, in order',
        },
        date: { type: 'string', description: 'YYYY-MM-DD (business local)' },
        quantity: {
          type: 'integer',
          minimum: 1,
          description: 'Identical units at once (default 1)',
        },
        partySize: { type: 'integer', minimum: 1, description: 'Guests (table bookings)' },
        preferredTime: { type: 'string', description: 'HH:MM local start the customer asked for' },
        afterTime: { type: 'string', description: 'HH:MM local; combos starting at or after' },
        beforeTime: { type: 'string', description: 'HH:MM local; combos starting at or before' },
      },
      required: ['serviceIds', 'date'],
      additionalProperties: false,
    },
  },
  {
    name: 'book_combo_appointment',
    description:
      'Book a combo returned by check_combo_availability as ONE atomic booking (all services or none). Pass the same `serviceIds`, the combo `localDate` as `date` and its `localStartTime` as `time` (business local — never UTC). Optionally pass each leg `resource.id` as `legResourceIds`.',
    parameters: {
      type: 'object',
      properties: {
        serviceIds: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 3 },
        date: { type: 'string', description: 'YYYY-MM-DD, business local date of the combo' },
        time: {
          type: 'string',
          description: 'HH:MM (24h), business local start of the FIRST service',
        },
        legResourceIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional resource id per service (same order as serviceIds)',
        },
        quantity: { type: 'integer', minimum: 1 },
        partySize: { type: 'integer', minimum: 1 },
        customerName: {
          type: 'string',
          description: 'Name of the customer you are chatting with (the requester)',
        },
        customerPhone: {
          type: 'string',
          description: "The chatting customer's own phone, if shared",
        },
        customerEmail: {
          type: 'string',
          description: "The chatting customer's own email, if shared",
        },
        forSomeoneElse: { type: 'boolean', description: 'true when booking for another person' },
        attendeeName: { type: 'string', description: 'Required when forSomeoneElse is true' },
        attendeePhone: { type: 'string' },
        notes: { type: 'string', maxLength: 1000 },
      },
      required: ['serviceIds', 'date', 'time', 'customerName'],
      additionalProperties: false,
    },
  },
  {
    name: 'join_waitlist',
    description:
      'Add this customer to the waitlist when no suitable time is free (fully booked or closed day) and they agree. The team is notified and will contact them when a slot opens.',
    parameters: {
      type: 'object',
      properties: {
        serviceId: { type: 'string', description: 'Service id from the SERVICE CATALOG, if known' },
        preferredDate: { type: 'string', description: 'YYYY-MM-DD, if the customer has one' },
        preferredTimeNote: {
          type: 'string',
          description: 'Free-text time preference, e.g. "after 18:00" or "weekend mornings"',
        },
        customerName: { type: 'string' },
        customerPhone: { type: 'string' },
        customerEmail: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['customerName'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_appointment',
    description: "Cancel one of this customer's upcoming bookings after they confirmed.",
    parameters: {
      type: 'object',
      properties: { bookingId: { type: 'string' } },
      required: ['bookingId'],
      additionalProperties: false,
    },
  },
];

export interface BookingToolsetDeps {
  tenantId: string;
  timezone: string;
  conversationId: string;
  /** The customer message that triggered this turn (idempotency anchor). */
  messageId: string;
  contactId: string;
  correlationId: string;
  bookingService: Pick<BookingService, 'create' | 'createCombo' | 'reschedule' | 'cancel'>;
  availabilityService: Pick<
    AvailabilityService,
    'getAvailability' | 'findAlternativeDays' | 'getComboAvailability'
  >;
  waitlistService: Pick<WaitlistService, 'create'>;
  /**
   * Live Safe Lead-Capture Mode (no connected calendar): only cancelling an
   * existing booking is exposed; new demand goes through human handoff.
   */
  leadCapture?: boolean;
}

/** Booking tools still exposed in Safe Lead-Capture Mode. */
export const LEAD_CAPTURE_TOOL_NAMES: readonly string[] = ['cancel_appointment'];

export interface BookingToolset extends LlmToolset {
  /** Last booking action of the turn, for `telemetry.bookingAction`. */
  lastAction(): BookingActionTelemetry | undefined;
}

function invalidArgs(error: z.ZodError): LlmToolResult {
  return {
    ok: false,
    code: 'INVALID_ARGUMENTS',
    message: error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; '),
  };
}

/**
 * Two-phase booking tools for one chat turn. Every tool is scoped to the
 * conversation's own contact (a customer can never touch another customer's
 * booking) and runs outside any DB transaction.
 */
export function createBookingToolset(deps: BookingToolsetDeps): BookingToolset {
  const actor: BookingActor = {
    kind: 'AI',
    conversationId: deps.conversationId,
    contactId: deps.contactId,
  };
  let last: BookingActionTelemetry | undefined;

  function record(action: BookingActionTelemetry): void {
    last = BookingActionTelemetrySchema.parse(action);
  }

  function confirmation(result: BookingResult, action: 'booked' | 'rescheduled'): LlmToolResult {
    const b = result.booking;
    const startAt = new Date(b.startAt);
    const endAt = new Date(b.endAt);
    record({
      action,
      bookingId: b.id,
      ...(b.serviceName !== null && { serviceName: b.serviceName }),
      resourceName: b.resourceName,
      startAt: b.startAt,
      endAt: b.endAt,
      bookingMode: b.bookingMode,
      calendarSynced: result.calendarSynced,
    });
    return {
      ok: true,
      data: {
        status: action,
        bookingId: b.id,
        serviceName: b.serviceName,
        resourceName: b.resourceName,
        bookingMode: b.bookingMode,
        // Business local time only: the model never sees (or has to convert) UTC.
        localDate: toLocalDate(startAt, deps.timezone),
        localTime: toLocalTime(startAt, deps.timezone),
        localEndDate: toLocalDate(endAt, deps.timezone),
        localEndTime: toLocalTime(endAt, deps.timezone),
        priceStatus: result.priceStatus,
        // Not priced yet → no number at all: the AI says the team will confirm the price.
        estimatedValueMinor: result.priceStatus === 'UNSET' ? null : b.estimatedValueMinor,
        currency: b.currency,
        businessAddress: result.businessAddress,
        googleMapsUrl: result.googleMapsUrl,
        depositPaymentUrl: result.depositPaymentUrl,
      },
    };
  }

  function slotView(
    slot: HourlySlot,
    names: ReadonlyMap<string, string>,
  ): {
    localDate: string;
    localTime: string;
    localEndTime: string;
    resources: { id: string; name: string }[];
  } {
    const startAt = new Date(slot.startAt);
    return {
      localDate: toLocalDate(startAt, deps.timezone),
      localTime: toLocalTime(startAt, deps.timezone),
      localEndTime: toLocalTime(new Date(slot.endAt), deps.timezone),
      resources: slot.resourceIds.map((id) => ({ id, name: names.get(id) ?? '' })),
    };
  }

  function comboView(
    combo: ComboSlot,
    view: {
      services: readonly Pick<
        BookableService,
        'id' | 'name' | 'priceMinor' | 'priceStatus' | 'currency'
      >[];
      resourceNames: ReadonlyMap<string, string>;
    },
    quantity: number,
  ) {
    const start = new Date(combo.startAt);
    const currency = view.services[0]?.currency ?? null;
    const hasUnsetPrice = view.services.some((svc) => svc.priceStatus === 'UNSET');
    return {
      localDate: toLocalDate(start, deps.timezone),
      localStartTime: toLocalTime(start, deps.timezone),
      localEndTime: toLocalTime(new Date(combo.endAt), deps.timezone),
      legs: combo.legs.map((leg, i) => ({
        serviceId: leg.serviceId,
        serviceName: view.services[i]?.name ?? '',
        priceStatus: view.services[i]?.priceStatus ?? 'UNSET',
        localTime: toLocalTime(new Date(leg.startAt), deps.timezone),
        localEndTime: toLocalTime(new Date(leg.endAt), deps.timezone),
        resource: { id: leg.resourceId, name: view.resourceNames.get(leg.resourceId) ?? '' },
      })),
      hasUnsetPrice,
      // Only summed when every service shares one currency; never a partial total
      // (any not-yet-priced leg → null, the AI says the team confirms the price).
      ...(currency !== null &&
        view.services.every((svc) => svc.currency === currency) && {
          totalPriceMinor: totalQuotablePrice(view.services, quantity),
          currency,
        }),
    };
  }

  function comboConfirmation(result: ComboResult): LlmToolResult {
    const first = result.legs[0];
    const last = result.legs.at(-1);
    record({
      action: 'combo_booked',
      comboGroupId: result.comboGroupId,
      ...(first !== undefined && { bookingId: first.id, startAt: first.startAt }),
      ...(last !== undefined && { endAt: last.endAt }),
      ...(first !== undefined && { bookingMode: first.bookingMode }),
      calendarSynced: result.calendarSynced.every(Boolean),
    });
    return {
      ok: true,
      data: {
        status: 'combo_booked',
        comboGroupId: result.comboGroupId,
        legs: result.legs.map((b) => ({
          bookingId: b.id,
          serviceName: b.serviceName,
          resourceName: b.resourceName,
          localDate: toLocalDate(new Date(b.startAt), deps.timezone),
          localTime: toLocalTime(new Date(b.startAt), deps.timezone),
          localEndTime: toLocalTime(new Date(b.endAt), deps.timezone),
        })),
        totalValueMinor: result.totalValueMinor,
        hasUnsetPrice: result.hasUnsetPrice,
        currency: first?.currency ?? null,
        businessAddress: result.businessAddress,
        googleMapsUrl: result.googleMapsUrl,
        depositPaymentUrl: result.depositPaymentUrl,
      },
    };
  }

  /** Business-local date + time → UTC instant, or a tool error the model can act on. */
  function localInstant(date: string, time: string): Date | LlmToolResult {
    const r = resolveLocalDateTime(date, time, deps.timezone);
    if (r.ok) return r.instant;
    return {
      ok: false,
      code: 'INVALID_LOCAL_TIME',
      message:
        r.reason === 'NONEXISTENT_LOCAL_TIME'
          ? `${time} does not exist on ${date} in ${deps.timezone} (clock change); pick another time`
          : `Invalid date/time ${date} ${time}; use YYYY-MM-DD and HH:MM`,
    };
  }

  /** Expected business failures go back to the model; anything else propagates. */
  // Per-turn fail-closed latch: once Google Calendar could not be read, every
  // calendar-dependent tool answers CALENDAR_UNAVAILABLE without retrying.
  let calendarUnavailable = false;

  async function guard(
    run: () => Promise<LlmToolResult>,
    conflict?: Omit<BookingActionTelemetry, 'action'>,
  ): Promise<LlmToolResult> {
    try {
      return await run();
    } catch (err: unknown) {
      if (err instanceof CalendarUnavailableError) {
        calendarUnavailable = true;
        return calendarUnavailableResult();
      }
      if (err instanceof ComboRescheduleError) {
        return { ok: false, code: 'COMBO_RESCHEDULE_UNSUPPORTED', message: err.message };
      }
      if (err instanceof DuplicateBookingError) {
        record({ action: 'conflict', ...conflict });
        const e = err.existing;
        return {
          ok: false,
          code: 'DUPLICATE_BOOKING',
          message: err.message,
          existingBooking: {
            id: e.id,
            serviceName: e.serviceName,
            resourceName: e.resourceName,
            localDate: toLocalDate(e.startAt, deps.timezone),
            localTime: toLocalTime(e.startAt, deps.timezone),
            localEndDate: toLocalDate(e.endAt, deps.timezone),
            localEndTime: toLocalTime(e.endAt, deps.timezone),
          },
        };
      }
      if (!(err instanceof AppError)) throw err;
      if (err.code === 'SLOT_UNAVAILABLE') record({ action: 'conflict', ...conflict });
      if (
        err.code === 'SLOT_UNAVAILABLE' ||
        err.code === 'VALIDATION_ERROR' ||
        err.code === 'NOT_FOUND' ||
        err.code === 'CONFLICT'
      ) {
        return { ok: false, code: err.code, message: err.message };
      }
      throw err;
    }
  }

  function calendarUnavailableResult(): LlmToolResult {
    return {
      ok: false,
      code: 'CALENDAR_UNAVAILABLE',
      nextStep: 'lead_capture',
      message:
        'Live availability cannot be checked right now. Do not offer or confirm any time. Collect the customer name, phone and wished date/time, then call request_human_handoff so the team confirms.',
    };
  }

  const handlers: Readonly<Record<string, (raw: unknown) => Promise<LlmToolResult>>> = {
    async check_availability(raw) {
      const parsed = CheckAvailabilityArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      return guard(async () => {
        const result = await deps.availabilityService.getAvailability(
          deps.tenantId,
          {
            serviceId: a.serviceId,
            ...(a.checkInDate !== undefined && a.checkOutDate !== undefined
              ? { checkIn: a.checkInDate, checkOut: a.checkOutDate }
              : { date: a.date }),
            ...(a.partySize !== undefined && { partySize: a.partySize }),
            ...(a.quantity !== undefined && { quantity: a.quantity }),
          },
          deps.correlationId,
        );
        record({ action: 'checked', bookingMode: result.mode });
        if (result.mode === 'MULTI_DAY') {
          return {
            ok: true,
            data: {
              mode: result.mode,
              available: result.available,
              ...(result.closureOverlapped && { closedByCalendar: true }),
              nightsCount: result.nightsCount,
              priceStatus: result.priceStatus,
              totalPriceMinor: result.totalPriceMinor,
              currency: result.currency,
              checkInAt: result.startAt,
              checkOutAt: result.endAt,
            },
          };
        }
        const names = new Map(result.resources.map((r) => [r.id, r.name]));
        const window = {
          preferredTime: a.preferredTime,
          afterTime: a.afterTime,
          beforeTime: a.beforeTime,
        };
        const { suggested, matchingCount } = suggestSlots(result.slots, window, deps.timezone);
        // Full or closed day: scan the nearest open days (one batched lookup).
        const alternativeDays =
          result.slots.length === 0
            ? await deps.availabilityService.findAlternativeDays(
                deps.tenantId,
                {
                  serviceId: a.serviceId,
                  fromDate: result.date,
                  ...(a.partySize !== undefined && { partySize: a.partySize }),
                  ...(a.quantity !== undefined && { quantity: a.quantity }),
                },
                deps.correlationId,
              )
            : [];
        const openDays = alternativeDays.filter((d) => d.slots.length > 0);
        return {
          ok: true,
          data: {
            mode: result.mode,
            date: result.date,
            closed: result.closed,
            // CALENDAR_CLOSURE = the venue is closed that day (not merely full).
            ...(result.closedReason !== null && { closedReason: result.closedReason }),
            ...(result.closureOverlapped && !result.closed && { partlyClosed: true }),
            ...(a.preferredTime !== undefined && { preferredTime: a.preferredTime }),
            ...(a.afterTime !== undefined && { afterTime: a.afterTime }),
            ...(a.beforeTime !== undefined && { beforeTime: a.beforeTime }),
            totalAvailableCount: result.slots.length,
            matchingCount,
            suggestedSlots: suggested.map((s) => slotView(s, names)),
            moreAvailable: result.slots.length > suggested.length,
            ...(result.slots.length === 0 && {
              // Day summaries only; the slots themselves stay capped at 2.
              alternativeDays: alternativeDays.map((d) => ({
                date: d.date,
                totalAvailableCount: d.slots.length,
              })),
              nextAvailableSlots: openDays
                .slice(0, MAX_SUGGESTED_SLOTS)
                .flatMap((d) => d.slots.slice(0, 1).map((s) => slotView(s, names))),
              waitlistAvailable: true,
            }),
          },
        };
      });
    },

    async book_appointment(raw) {
      const parsed = BookAppointmentArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      const hourly = a.date !== undefined && a.time !== undefined;
      let startAt: Date | undefined;
      if (a.date !== undefined && a.time !== undefined) {
        const instant = localInstant(a.date, a.time);
        if (!(instant instanceof Date)) return instant;
        startAt = instant;
      }
      // Local anchor: the same requested slot always maps to the same key.
      const anchor = hourly ? `${a.date ?? ''}T${a.time ?? ''}` : (a.checkInDate ?? '');
      return guard(
        async () => {
          const result = await deps.bookingService.create(
            deps.tenantId,
            {
              serviceId: a.serviceId,
              ...(startAt !== undefined && { startAt }),
              ...(startAt === undefined &&
                a.checkInDate !== undefined && { checkInDate: a.checkInDate }),
              ...(a.checkOutDate !== undefined && { checkOutDate: a.checkOutDate }),
              ...(a.resourceId !== undefined && { resourceId: a.resourceId }),
              ...(a.partySize !== undefined && { partySize: a.partySize }),
              ...(a.adultsCount !== undefined && { adultsCount: a.adultsCount }),
              ...(a.childrenCount !== undefined && { childrenCount: a.childrenCount }),
              ...(a.quantity !== undefined && { quantity: a.quantity }),
              customerName: a.customerName,
              ...(a.customerPhone !== undefined && { customerPhone: a.customerPhone }),
              ...(a.customerEmail !== undefined && { customerEmail: a.customerEmail }),
              ...(a.forSomeoneElse === true &&
                a.attendeeName !== undefined && {
                  attendee: {
                    name: a.attendeeName,
                    ...(a.attendeePhone !== undefined && { phone: a.attendeePhone }),
                  },
                }),
              ...(a.notes !== undefined && a.notes !== '' && { notes: a.notes }),
              // Deterministic: a retried turn can never double-book.
              idempotencyKey: `chat:${deps.conversationId}:${deps.messageId}:${a.serviceId}:${anchor}`,
            },
            actor,
            deps.correlationId,
          );
          return confirmation(result, 'booked');
        },
        { ...(startAt !== undefined && { startAt: startAt.toISOString() }) },
      );
    },

    async reschedule_appointment(raw) {
      const parsed = RescheduleArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      let time: { startAt: Date } | { checkInDate: string; checkOutDate: string };
      if (a.newDate !== undefined && a.newTime !== undefined) {
        const instant = localInstant(a.newDate, a.newTime);
        if (!(instant instanceof Date)) return instant;
        time = { startAt: instant };
      } else if (a.newCheckInDate !== undefined && a.newCheckOutDate !== undefined) {
        time = { checkInDate: a.newCheckInDate, checkOutDate: a.newCheckOutDate };
      } else {
        // Unreachable: RescheduleArgs.refine requires one complete pair.
        return {
          ok: false,
          code: 'INVALID_ARGUMENTS',
          message: 'Provide newDate and newTime, or newCheckInDate and newCheckOutDate',
        };
      }
      return guard(
        async () => {
          const result = await deps.bookingService.reschedule(
            deps.tenantId,
            a.bookingId,
            time,
            actor,
            deps.correlationId,
          );
          return confirmation(result, 'rescheduled');
        },
        {
          bookingId: a.bookingId,
          ...('startAt' in time && { startAt: time.startAt.toISOString() }),
        },
      );
    },

    async join_waitlist(raw) {
      const parsed = JoinWaitlistArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      return guard(async () => {
        const { entry, created } = await deps.waitlistService.create(
          deps.tenantId,
          {
            contact: {
              name: a.customerName,
              phone: a.customerPhone,
              email: a.customerEmail,
            },
            ...(a.serviceId !== undefined && { serviceId: a.serviceId }),
            ...(a.preferredDate !== undefined && { preferredDate: a.preferredDate }),
            ...(a.preferredTimeNote !== undefined && { preferredTimeNote: a.preferredTimeNote }),
            ...(a.notes !== undefined && a.notes !== '' && { notes: a.notes }),
          },
          actor,
          deps.correlationId,
        );
        record({
          action: 'waitlisted',
          ...(entry.serviceName !== null && { serviceName: entry.serviceName }),
        });
        return {
          ok: true,
          data: {
            status: created ? 'waitlisted' : 'already_waitlisted',
            waitlistEntryId: entry.id,
            serviceName: entry.serviceName,
            preferredDate: entry.preferredDate,
            preferredTimeNote: entry.preferredTimeNote,
          },
        };
      });
    },

    async cancel_appointment(raw) {
      const parsed = CancelArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      return guard(async () => {
        const b = await deps.bookingService.cancel(
          deps.tenantId,
          parsed.data.bookingId,
          actor,
          'cancelled by customer via chat',
          deps.correlationId,
        );
        record({
          action: 'cancelled',
          bookingId: b.id,
          ...(b.serviceName !== null && { serviceName: b.serviceName }),
          resourceName: b.resourceName,
          startAt: b.startAt,
          endAt: b.endAt,
          bookingMode: b.bookingMode,
        });
        const startAt = new Date(b.startAt);
        return {
          ok: true,
          data: {
            status: 'cancelled',
            bookingId: b.id,
            serviceName: b.serviceName,
            localDate: toLocalDate(startAt, deps.timezone),
            localTime: toLocalTime(startAt, deps.timezone),
            localEndTime: toLocalTime(new Date(b.endAt), deps.timezone),
            // An AI cancel of one combo leg cancels the whole combo.
            ...(b.comboGroupId !== null && { comboCancelled: true }),
          },
        };
      });
    },

    async check_combo_availability(raw) {
      const parsed = CheckComboArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      return guard(async () => {
        const dates = Array.from({ length: ALTERNATIVE_DAYS_SCAN + 1 }, (_, i) =>
          addLocalDays(a.date, i),
        );
        const view = await deps.availabilityService.getComboAvailability(
          deps.tenantId,
          {
            serviceIds: a.serviceIds,
            dates,
            ...(a.quantity !== undefined && { quantity: a.quantity }),
            ...(a.partySize !== undefined && { partySize: a.partySize }),
          },
          deps.correlationId,
        );
        record({ action: 'checked', bookingMode: view.mode });
        const [day, ...later] = view.days;
        if (day === undefined) throw new Error('combo availability without days');
        const window = {
          preferredTime: a.preferredTime,
          afterTime: a.afterTime,
          beforeTime: a.beforeTime,
        };
        const { suggested, matchingCount } = suggestSlots(day.combos, window, deps.timezone);
        // Strict cap: suggested + next-day combos never exceed MAX_SUGGESTED_SLOTS.
        const room = MAX_SUGGESTED_SLOTS - suggested.length;
        const nextAvailable =
          suggested.length === 0
            ? later
                .filter((d) => d.combos.length > 0)
                .slice(0, room)
                .flatMap((d) => d.combos.slice(0, 1))
            : [];
        return {
          ok: true,
          data: {
            mode: view.mode,
            date: day.date,
            closed: day.closed,
            ...(day.closedReason !== null && { closedReason: day.closedReason }),
            totalAvailableCount: day.combos.length,
            matchingCount,
            suggestedCombos: suggested.map((c) => comboView(c, view, a.quantity ?? 1)),
            moreAvailable: day.combos.length > suggested.length,
            ...(suggested.length === 0 && {
              nextAvailableCombos: nextAvailable.map((c) => comboView(c, view, a.quantity ?? 1)),
              waitlistAvailable: true,
            }),
          },
        };
      });
    },

    async book_combo_appointment(raw) {
      const parsed = BookComboArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      const instant = localInstant(a.date, a.time);
      if (!(instant instanceof Date)) return instant;
      const digest = createHash('sha256')
        .update(`${a.serviceIds.join(',')}|${a.date}T${a.time}`)
        .digest('hex')
        .slice(0, 16);
      return guard(
        async () => {
          const result = await deps.bookingService.createCombo(
            deps.tenantId,
            {
              serviceIds: a.serviceIds,
              startAt: instant,
              ...(a.legResourceIds !== undefined && { legResourceIds: a.legResourceIds }),
              ...(a.quantity !== undefined && { quantity: a.quantity }),
              ...(a.partySize !== undefined && { partySize: a.partySize }),
              customerName: a.customerName,
              ...(a.customerPhone !== undefined && { customerPhone: a.customerPhone }),
              ...(a.customerEmail !== undefined && { customerEmail: a.customerEmail }),
              ...(a.forSomeoneElse === true &&
                a.attendeeName !== undefined && {
                  attendee: {
                    name: a.attendeeName,
                    ...(a.attendeePhone !== undefined && { phone: a.attendeePhone }),
                  },
                }),
              ...(a.notes !== undefined && a.notes !== '' && { notes: a.notes }),
              // Deterministic: a retried turn can never double-book the combo.
              idempotencyKey: `chat:${deps.conversationId}:${deps.messageId}:combo:${digest}`,
            },
            actor,
            deps.correlationId,
          );
          return comboConfirmation(result);
        },
        { startAt: instant.toISOString() },
      );
    },
  };

  const leadCapture = deps.leadCapture === true;
  return {
    definitions: leadCapture
      ? BOOKING_TOOL_DEFINITIONS.filter((d) => LEAD_CAPTURE_TOOL_NAMES.includes(d.name))
      : BOOKING_TOOL_DEFINITIONS,
    async execute(name, rawArgs) {
      if (leadCapture && !LEAD_CAPTURE_TOOL_NAMES.includes(name)) {
        // Defence in depth: a hallucinated call can never book an unverified live slot.
        return {
          ok: false,
          code: 'LEAD_CAPTURE_MODE',
          message:
            'Online booking is not available on this channel. Collect the booking details and call request_human_handoff.',
        };
      }
      if (calendarUnavailable && CALENDAR_DEPENDENT_TOOLS.has(name)) {
        return calendarUnavailableResult();
      }
      const handler = handlers[name];
      if (handler === undefined) {
        return { ok: false, code: 'UNKNOWN_TOOL', message: `Unknown tool ${name}` };
      }
      return handler(rawArgs);
    },
    lastAction: () => last,
  };
}
