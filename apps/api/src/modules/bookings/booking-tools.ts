import {
  AppError,
  type BookingActionTelemetry,
  BookingActionTelemetrySchema,
  CustomerEmailSchema,
  CustomerPhoneSchema,
  IsoDateTimeSchema,
  LocalDateSchema,
  toLocalDate,
  WAITLIST_TIME_NOTE_MAX_LENGTH,
  type HourlySlot,
  toLocalTime,
} from '@stratosfera/shared';
import { z } from 'zod';
import type { LlmToolDefinition, LlmToolResult, LlmToolset } from '../ai/llm-provider';
import type { AvailabilityService } from './availability.service';
import { DuplicateBookingError } from './booking-errors';
import type { BookingActor, BookingResult, BookingService } from './booking.service';
import type { WaitlistService } from './waitlist.service';

/** Max slots echoed back to the model (keeps tool payloads and prompts small). */
const MAX_SLOTS_RETURNED = 12;
/** Max slots per alternative day echoed back to the model. */
const MAX_ALTERNATIVE_SLOTS = 6;

const CheckAvailabilityArgs = z
  .object({
    serviceId: z.uuid(),
    date: LocalDateSchema.optional(),
    checkInDate: LocalDateSchema.optional(),
    checkOutDate: LocalDateSchema.optional(),
    partySize: z.number().int().min(1).max(1000).optional(),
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
    startAt: IsoDateTimeSchema.optional(),
    checkInDate: LocalDateSchema.optional(),
    checkOutDate: LocalDateSchema.optional(),
    resourceId: z.uuid().optional(),
    partySize: z.number().int().min(1).max(1000).optional(),
    adultsCount: z.number().int().min(1).max(1000).optional(),
    childrenCount: z.number().int().min(0).max(1000).optional(),
    customerName: z.string().trim().min(1).max(120),
    customerPhone: CustomerPhoneSchema.optional(),
    customerEmail: CustomerEmailSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .refine(
    (a) => a.startAt !== undefined || (a.checkInDate !== undefined && a.checkOutDate !== undefined),
    { error: 'Provide startAt, or checkInDate and checkOutDate' },
  );

const JoinWaitlistArgs = z.object({
  serviceId: z.uuid().optional(),
  preferredDate: LocalDateSchema.optional(),
  preferredTimeNote: z.string().trim().min(1).max(WAITLIST_TIME_NOTE_MAX_LENGTH).optional(),
  customerName: z.string().trim().min(1).max(120),
  customerPhone: CustomerPhoneSchema.optional(),
  customerEmail: CustomerEmailSchema.optional(),
  notes: z.string().trim().max(1000).optional(),
});

const RescheduleArgs = z.object({
  bookingId: z.uuid(),
  /** ISO datetime (hourly / table) or YYYY-MM-DD check-in date (multi-day). */
  newStartAt: z.union([IsoDateTimeSchema, LocalDateSchema]),
  newCheckOutDate: LocalDateSchema.optional(),
});

const CancelArgs = z.object({ bookingId: z.uuid() });

export const BOOKING_TOOL_DEFINITIONS: readonly LlmToolDefinition[] = [
  {
    name: 'check_availability',
    description:
      'List free booking slots for a service. Use `date` (YYYY-MM-DD, tenant local) for hourly/table bookings, or checkInDate + checkOutDate for multi-day stays. Call this before suggesting times.',
    parameters: {
      type: 'object',
      properties: {
        serviceId: { type: 'string', description: 'Service id from the SERVICE CATALOG' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        checkInDate: { type: 'string', description: 'YYYY-MM-DD (multi-day only)' },
        checkOutDate: { type: 'string', description: 'YYYY-MM-DD (multi-day only)' },
        partySize: { type: 'integer', minimum: 1, description: 'Guests (table bookings)' },
      },
      required: ['serviceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'book_appointment',
    description:
      'Create a confirmed booking once the customer agreed on the service, time and gave their name. Use an exact `startAt` returned by check_availability (ISO 8601 with offset), or checkInDate + checkOutDate for stays.',
    parameters: {
      type: 'object',
      properties: {
        serviceId: { type: 'string' },
        startAt: { type: 'string', description: 'ISO 8601 datetime with offset' },
        checkInDate: { type: 'string' },
        checkOutDate: { type: 'string' },
        resourceId: { type: 'string', description: 'Optional specialist/table/room id' },
        partySize: { type: 'integer', minimum: 1 },
        adultsCount: { type: 'integer', minimum: 1, description: 'Adults (multi-day stays)' },
        childrenCount: { type: 'integer', minimum: 0, description: 'Children (multi-day stays)' },
        customerName: { type: 'string' },
        customerPhone: {
          type: 'string',
          description: 'Phone / WhatsApp number for reminders, only if the customer shared it',
        },
        customerEmail: {
          type: 'string',
          description: 'Email for reminders, only if the customer shared it',
        },
        notes: {
          type: 'string',
          maxLength: 1000,
          description:
            'Optional booking notes: unanswered customer questions, insurance details, occasion, or a "[Friend / Referral: <name>]" tag',
        },
      },
      required: ['serviceId', 'customerName'],
      additionalProperties: false,
    },
  },
  {
    name: 'reschedule_appointment',
    description:
      "Move one of this customer's upcoming bookings (ids are listed under UPCOMING BOOKINGS). `newStartAt` is an ISO datetime, or the new check-in date for stays together with newCheckOutDate.",
    parameters: {
      type: 'object',
      properties: {
        bookingId: { type: 'string' },
        newStartAt: { type: 'string' },
        newCheckOutDate: { type: 'string' },
      },
      required: ['bookingId', 'newStartAt'],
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
  bookingService: Pick<BookingService, 'create' | 'reschedule' | 'cancel'>;
  availabilityService: Pick<AvailabilityService, 'getAvailability' | 'findAlternativeDays'>;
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
        startAt: b.startAt,
        endAt: b.endAt,
        localDate: toLocalDate(startAt, deps.timezone),
        localTime: toLocalTime(startAt, deps.timezone),
        localEndDate: toLocalDate(new Date(b.endAt), deps.timezone),
        estimatedValueMinor: b.estimatedValueMinor,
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
  ): { startAt: string; localTime: string; resources: { id: string; name: string }[] } {
    return {
      startAt: slot.startAt,
      localTime: toLocalTime(new Date(slot.startAt), deps.timezone),
      resources: slot.resourceIds.map((id) => ({ id, name: names.get(id) ?? '' })),
    };
  }

  /** Expected business failures go back to the model; anything else propagates. */
  async function guard(
    run: () => Promise<LlmToolResult>,
    conflict?: Omit<BookingActionTelemetry, 'action'>,
  ): Promise<LlmToolResult> {
    try {
      return await run();
    } catch (err: unknown) {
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
              nightsCount: result.nightsCount,
              totalPriceMinor: result.totalPriceMinor,
              currency: result.currency,
              checkInAt: result.startAt,
              checkOutAt: result.endAt,
            },
          };
        }
        const names = new Map(result.resources.map((r) => [r.id, r.name]));
        // Full or closed day: scan the nearest open days (one batched lookup).
        const alternativeDays =
          result.slots.length === 0
            ? await deps.availabilityService.findAlternativeDays(
                deps.tenantId,
                {
                  serviceId: a.serviceId,
                  fromDate: result.date,
                  ...(a.partySize !== undefined && { partySize: a.partySize }),
                },
                deps.correlationId,
              )
            : [];
        return {
          ok: true,
          data: {
            mode: result.mode,
            date: result.date,
            closed: result.closed,
            totalFreeSlots: result.slots.length,
            slots: result.slots.slice(0, MAX_SLOTS_RETURNED).map((s) => slotView(s, names)),
            ...(result.slots.length === 0 && {
              alternativeDays: alternativeDays.map((d) => ({
                date: d.date,
                totalFreeSlots: d.slots.length,
                slots: d.slots.slice(0, MAX_ALTERNATIVE_SLOTS).map((s) => slotView(s, names)),
              })),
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
      const anchor = a.startAt ?? a.checkInDate ?? '';
      return guard(
        async () => {
          const result = await deps.bookingService.create(
            deps.tenantId,
            {
              serviceId: a.serviceId,
              ...(a.startAt !== undefined && { startAt: new Date(a.startAt) }),
              ...(a.checkInDate !== undefined && { checkInDate: a.checkInDate }),
              ...(a.checkOutDate !== undefined && { checkOutDate: a.checkOutDate }),
              ...(a.resourceId !== undefined && { resourceId: a.resourceId }),
              ...(a.partySize !== undefined && { partySize: a.partySize }),
              ...(a.adultsCount !== undefined && { adultsCount: a.adultsCount }),
              ...(a.childrenCount !== undefined && { childrenCount: a.childrenCount }),
              customerName: a.customerName,
              ...(a.customerPhone !== undefined && { customerPhone: a.customerPhone }),
              ...(a.customerEmail !== undefined && { customerEmail: a.customerEmail }),
              ...(a.notes !== undefined && a.notes !== '' && { notes: a.notes }),
              // Deterministic: a retried turn can never double-book.
              idempotencyKey: `chat:${deps.conversationId}:${deps.messageId}:${a.serviceId}:${anchor}`,
            },
            actor,
            deps.correlationId,
          );
          return confirmation(result, 'booked');
        },
        { ...(a.startAt !== undefined && { startAt: a.startAt }) },
      );
    },

    async reschedule_appointment(raw) {
      const parsed = RescheduleArgs.safeParse(raw);
      if (!parsed.success) return invalidArgs(parsed.error);
      const a = parsed.data;
      const isDate = LocalDateSchema.safeParse(a.newStartAt).success;
      if (isDate && a.newCheckOutDate === undefined) {
        return {
          ok: false,
          code: 'INVALID_ARGUMENTS',
          message: 'newCheckOutDate is required when newStartAt is a date',
        };
      }
      return guard(
        async () => {
          const result = await deps.bookingService.reschedule(
            deps.tenantId,
            a.bookingId,
            isDate
              ? {
                  checkInDate: a.newStartAt,
                  ...(a.newCheckOutDate !== undefined && { checkOutDate: a.newCheckOutDate }),
                }
              : { startAt: new Date(a.newStartAt) },
            actor,
            deps.correlationId,
          );
          return confirmation(result, 'rescheduled');
        },
        { bookingId: a.bookingId, ...(!isDate && { startAt: a.newStartAt }) },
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
          },
        };
      });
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
      const handler = handlers[name];
      if (handler === undefined) {
        return { ok: false, code: 'UNKNOWN_TOOL', message: `Unknown tool ${name}` };
      }
      return handler(rawArgs);
    },
    lastAction: () => last,
  };
}
