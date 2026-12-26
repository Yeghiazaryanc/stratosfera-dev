import { z } from 'zod';
import { CategoryInputSchema } from './categories';
import { IsoDateTimeSchema, UuidSchema, nonEmptyPatch } from './common';
import { SupportedCurrencySchema } from './currency';
import { PriceStatusSchema } from './services';
import { CursorPaginationQuerySchema, cursorPageSchema } from './pagination';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const BOOKING_MODES = ['HOURLY', 'TABLE', 'MULTI_DAY'] as const;
export const BookingModeSchema = z.enum(BOOKING_MODES);
export type BookingMode = z.infer<typeof BookingModeSchema>;

export const RESOURCE_KINDS = ['SPECIALIST', 'TABLE', 'ROOM', 'COURT'] as const;
export const ResourceKindSchema = z.enum(RESOURCE_KINDS);
export type ResourceKind = z.infer<typeof ResourceKindSchema>;

export const BOOKING_STATUSES = ['PENDING', 'CONFIRMED', 'CANCELLED', 'NO_SHOW'] as const;
export const BookingStatusSchema = z.enum(BOOKING_STATUSES);
export type BookingStatus = z.infer<typeof BookingStatusSchema>;

export const CALENDAR_SYNC_STATUSES = [
  'NOT_CONNECTED',
  'SYNCED',
  'PENDING_SYNC',
  'FAILED',
] as const;
export const CalendarSyncStatusSchema = z.enum(CALENDAR_SYNC_STATUSES);
export type CalendarSyncStatus = z.infer<typeof CalendarSyncStatusSchema>;

export const BookingActorSchema = z.enum(['AI', 'HUMAN']);
export type BookingActor = z.infer<typeof BookingActorSchema>;

/** Strict calendar date `YYYY-MM-DD` (validated for real dates by the engine). */
export const LocalDateSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, { error: 'Use YYYY-MM-DD' });

// ---------------------------------------------------------------------------
// Booking resources (specialists / tables / rooms / courts)
// ---------------------------------------------------------------------------

export const BOOKING_RESOURCE_MAX_CAPACITY = 1000;

export const BookingResourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: ResourceKindSchema,
  capacity: z.number().int(),
  unitCapacity: z.number().int(),
  category: z.string().nullable(),
  googleCalendarId: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BookingResourceDto = z.infer<typeof BookingResourceSchema>;

export const BookingResourceListSchema = z.object({ items: z.array(BookingResourceSchema) });
export type BookingResourceList = z.infer<typeof BookingResourceListSchema>;

const ResourceFields = {
  name: z.string().trim().min(1, { error: 'Enter a name' }).max(80),
  kind: ResourceKindSchema,
  capacity: z
    .number({ error: 'Enter a capacity' })
    .int()
    .min(1, { error: 'Minimum 1' })
    .max(BOOKING_RESOURCE_MAX_CAPACITY),
  unitCapacity: z
    .number({ error: 'Enter the number of units' })
    .int()
    .min(1, { error: 'Minimum 1' })
    .max(BOOKING_RESOURCE_MAX_CAPACITY),
  category: CategoryInputSchema,
  googleCalendarId: z.string().trim().min(1).max(255).nullable(),
  isActive: z.boolean(),
};

export const CreateBookingResourceRequestSchema = z.object({
  name: ResourceFields.name,
  kind: ResourceFields.kind.default('SPECIALIST'),
  capacity: ResourceFields.capacity.default(1),
  unitCapacity: ResourceFields.unitCapacity.default(1),
  category: ResourceFields.category.optional(),
  googleCalendarId: ResourceFields.googleCalendarId.optional(),
  isActive: ResourceFields.isActive.default(true),
});
export type CreateBookingResourceRequest = z.infer<typeof CreateBookingResourceRequestSchema>;

export const UpdateBookingResourceRequestSchema = nonEmptyPatch(
  z.object({
    name: ResourceFields.name.optional(),
    kind: ResourceFields.kind.optional(),
    capacity: ResourceFields.capacity.optional(),
    unitCapacity: ResourceFields.unitCapacity.optional(),
    category: ResourceFields.category.optional(),
    googleCalendarId: ResourceFields.googleCalendarId.optional(),
    isActive: ResourceFields.isActive.optional(),
  }),
);
export type UpdateBookingResourceRequest = z.infer<typeof UpdateBookingResourceRequestSchema>;

export const ListBookingResourcesQuerySchema = z.object({
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

const GuestCountSchema = z.coerce.number().int().min(1).max(BOOKING_RESOURCE_MAX_CAPACITY);

export const AvailabilityQuerySchema = z
  .object({
    serviceId: UuidSchema,
    date: LocalDateSchema.optional(),
    checkIn: LocalDateSchema.optional(),
    checkOut: LocalDateSchema.optional(),
    resourceId: UuidSchema.optional(),
    partySize: GuestCountSchema.optional(),
    adults: GuestCountSchema.optional(),
    children: z.coerce.number().int().min(0).max(BOOKING_RESOURCE_MAX_CAPACITY).optional(),
    /** Parallel units requested (e.g. 2 rooms, 2 massage beds). */
    quantity: GuestCountSchema.optional(),
  })
  .refine((q) => (q.date !== undefined) !== (q.checkIn !== undefined || q.checkOut !== undefined), {
    error: 'Provide either date, or checkIn and checkOut',
    path: ['date'],
  })
  .refine((q) => (q.checkIn === undefined) === (q.checkOut === undefined), {
    error: 'checkIn and checkOut must be provided together',
    path: ['checkOut'],
  });
export type AvailabilityQuery = z.infer<typeof AvailabilityQuerySchema>;

export const AvailabilityResourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: ResourceKindSchema,
  capacity: z.number().int(),
  unitCapacity: z.number().int(),
  categoryKey: z.string().nullable(),
});

export const ClosedReasonSchema = z.enum(['BUSINESS_HOURS', 'CALENDAR_CLOSURE']);

export const HourlyAvailabilityResponseSchema = z.object({
  mode: z.enum(['HOURLY', 'TABLE']),
  date: z.string(),
  timezone: z.string(),
  closed: z.boolean(),
  closedReason: ClosedReasonSchema.nullable(),
  closureOverlapped: z.boolean(),
  durationMinutes: z.number().int(),
  slots: z.array(
    z.object({ startAt: z.string(), endAt: z.string(), resourceIds: z.array(z.uuid()) }),
  ),
  resources: z.array(AvailabilityResourceSchema),
});

export const MultiDayAvailabilityResponseSchema = z.object({
  mode: z.literal('MULTI_DAY'),
  checkInDate: z.string(),
  checkOutDate: z.string(),
  timezone: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  nightsCount: z.number().int(),
  /** null while the room's price is not filled in (`UNSET`) — never quote 0. */
  totalPriceMinor: z.number().int().nullable(),
  priceStatus: PriceStatusSchema,
  currency: SupportedCurrencySchema,
  available: z.boolean(),
  closureOverlapped: z.boolean(),
  resourceIds: z.array(z.uuid()),
  resources: z.array(AvailabilityResourceSchema),
});

export const AvailabilityResponseSchema = z.discriminatedUnion('mode', [
  HourlyAvailabilityResponseSchema,
  MultiDayAvailabilityResponseSchema,
]);
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;
export type HourlyAvailabilityResponse = z.infer<typeof HourlyAvailabilityResponseSchema>;
export type MultiDayAvailabilityResponse = z.infer<typeof MultiDayAvailabilityResponseSchema>;

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

/** E.164-ish: optional +, 7–15 digits (spaces / dashes / parentheses stripped). */
export const CustomerPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s()-]/g, ''))
  .pipe(z.string().regex(/^\+?\d{7,15}$/, { error: 'Enter a valid phone number' }));

/** Customer email for reminders / Review Booster (normalized: trimmed + lowercase). */
export const CustomerEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ error: 'Enter a valid email address' }));

export const IdempotencyKeySchema = z
  .string()
  .min(8)
  .max(200)
  .regex(/^[A-Za-z0-9:_.@+-]+$/, { error: 'Invalid idempotency key' });

export const BookingSchema = z.object({
  id: z.uuid(),
  status: BookingStatusSchema,
  bookingMode: BookingModeSchema,
  serviceId: z.uuid().nullable(),
  serviceName: z.string().nullable(),
  resourceId: z.uuid(),
  resourceName: z.string(),
  resourceKind: ResourceKindSchema,
  contactId: z.uuid(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  customerEmail: z.string().nullable(),
  conversationId: z.uuid().nullable(),
  startAt: z.string(),
  endAt: z.string(),
  partySize: z.number().int().nullable(),
  adultsCount: z.number().int().nullable(),
  childrenCount: z.number().int().nullable(),
  quantity: z.number().int(),
  comboGroupId: z.uuid().nullable(),
  comboPosition: z.number().int().nullable(),
  estimatedValueMinor: z.number().int(),
  currency: z.string(),
  isAfterHoursBooking: z.boolean(),
  bookedBy: BookingActorSchema,
  calendarSyncStatus: CalendarSyncStatusSchema,
  notes: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BookingDto = z.infer<typeof BookingSchema>;

export const BookingPageSchema = cursorPageSchema(BookingSchema);
export type BookingPage = z.infer<typeof BookingPageSchema>;

export const CreateBookingRequestSchema = z
  .object({
    serviceId: UuidSchema,
    startAt: IsoDateTimeSchema.optional(),
    checkInDate: LocalDateSchema.optional(),
    checkOutDate: LocalDateSchema.optional(),
    resourceId: UuidSchema.optional(),
    partySize: z.number().int().min(1).max(BOOKING_RESOURCE_MAX_CAPACITY).optional(),
    adultsCount: z.number().int().min(1).max(BOOKING_RESOURCE_MAX_CAPACITY).optional(),
    childrenCount: z.number().int().min(0).max(BOOKING_RESOURCE_MAX_CAPACITY).optional(),
    quantity: z.number().int().min(1).max(BOOKING_RESOURCE_MAX_CAPACITY).optional(),
    customerName: z.string().trim().min(1, { error: 'Enter the customer name' }).max(120),
    customerPhone: CustomerPhoneSchema.optional(),
    customerEmail: CustomerEmailSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
    idempotencyKey: IdempotencyKeySchema.optional(),
  })
  .refine(
    (b) =>
      (b.startAt !== undefined) !== (b.checkInDate !== undefined || b.checkOutDate !== undefined),
    { error: 'Provide either startAt, or checkInDate and checkOutDate', path: ['startAt'] },
  )
  .refine((b) => (b.checkInDate === undefined) === (b.checkOutDate === undefined), {
    error: 'checkInDate and checkOutDate must be provided together',
    path: ['checkOutDate'],
  });
export type CreateBookingRequest = z.infer<typeof CreateBookingRequestSchema>;

export const RescheduleBookingRequestSchema = z
  .object({
    startAt: IsoDateTimeSchema.optional(),
    checkInDate: LocalDateSchema.optional(),
    checkOutDate: LocalDateSchema.optional(),
    resourceId: UuidSchema.optional(),
  })
  .refine(
    (b) =>
      (b.startAt !== undefined) !== (b.checkInDate !== undefined || b.checkOutDate !== undefined),
    { error: 'Provide either startAt, or checkInDate and checkOutDate', path: ['startAt'] },
  )
  .refine((b) => (b.checkInDate === undefined) === (b.checkOutDate === undefined), {
    error: 'checkInDate and checkOutDate must be provided together',
    path: ['checkOutDate'],
  });
export type RescheduleBookingRequest = z.infer<typeof RescheduleBookingRequestSchema>;

export const CancelBookingRequestSchema = z
  .object({ reason: z.string().trim().max(500).optional() })
  .default({});
export type CancelBookingRequest = z.infer<typeof CancelBookingRequestSchema>;

export const ListBookingsQuerySchema = CursorPaginationQuerySchema.extend({
  status: BookingStatusSchema.optional(),
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
  order: z.enum(['asc', 'desc']).default('asc'),
});
export type ListBookingsQuery = z.infer<typeof ListBookingsQuerySchema>;

// ---------------------------------------------------------------------------
// AI tool-calling telemetry
// ---------------------------------------------------------------------------

export const BookingActionKindSchema = z.enum([
  'checked',
  'booked',
  'rescheduled',
  'cancelled',
  'conflict',
  'waitlisted',
  'combo_booked',
]);
export type BookingActionKind = z.infer<typeof BookingActionKindSchema>;

export const BookingActionTelemetrySchema = z.object({
  action: BookingActionKindSchema,
  bookingId: z.uuid().optional(),
  serviceName: z.string().optional(),
  resourceName: z.string().optional(),
  startAt: z.string().optional(),
  endAt: z.string().optional(),
  bookingMode: BookingModeSchema.optional(),
  calendarSynced: z.boolean().optional(),
  comboGroupId: z.uuid().optional(),
});
export type BookingActionTelemetry = z.infer<typeof BookingActionTelemetrySchema>;

// ---------------------------------------------------------------------------
// Reminder queue (BullMQ)
// ---------------------------------------------------------------------------

export const BOOKING_REMINDERS_QUEUE = 'booking-reminders';

export const REMINDER_KINDS = ['24h', '2h'] as const;
export const ReminderKindSchema = z.enum(REMINDER_KINDS);
export type ReminderKind = z.infer<typeof ReminderKindSchema>;

export const REMINDER_OFFSET_MS: Readonly<Record<ReminderKind, number>> = {
  '24h': 24 * 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
};

export const ReminderJobPayloadSchema = z.object({
  tenantId: UuidSchema,
  bookingId: UuidSchema,
  kind: ReminderKindSchema,
  /** `startAt` at scheduling time — a mismatch at fire time means the booking moved. */
  startAt: IsoDateTimeSchema,
  correlationId: z.string().min(1).max(128),
});
export type ReminderJobPayload = z.infer<typeof ReminderJobPayloadSchema>;

// ---------------------------------------------------------------------------
// Google Calendar sync retry queue (BullMQ)
// ---------------------------------------------------------------------------

export const CALENDAR_SYNC_QUEUE = 'calendar-sync';

export const CalendarSyncJobPayloadSchema = z.object({
  tenantId: UuidSchema,
  bookingId: UuidSchema,
  correlationId: z.string().min(1).max(128),
});
export type CalendarSyncJobPayload = z.infer<typeof CalendarSyncJobPayloadSchema>;

/** BullMQ queue of the repeatable sweep that re-enqueues lost or failed calendar syncs. */
export const CALENDAR_SYNC_SWEEP_QUEUE = 'calendar-sync-sweep';
export const CALENDAR_SYNC_SWEEP_JOB = 'calendar-sync-sweep-tick';
export const CALENDAR_SYNC_SWEEP_INTERVAL_MS = 5 * 60_000;

export const CalendarSyncSweepPayloadSchema = z.object({
  correlationId: z.string().min(1).max(128),
});
export type CalendarSyncSweepPayload = z.infer<typeof CalendarSyncSweepPayloadSchema>;
