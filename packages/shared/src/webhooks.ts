import { z } from 'zod';
import { BookingModeSchema, BookingStatusSchema } from './bookings';

/** BullMQ queue for SSRF-safe outbound booking webhooks (Zapier / Make). */
export const OUTBOUND_WEBHOOKS_QUEUE = 'outbound-webhooks';
export const OUTBOUND_WEBHOOK_MAX_ATTEMPTS = 5;

export const OUTBOUND_WEBHOOK_EVENTS = [
  'booking.created',
  'booking.rescheduled',
  'booking.cancelled',
  'webhook.test',
] as const;
export const OutboundWebhookEventSchema = z.enum(OUTBOUND_WEBHOOK_EVENTS);
export type OutboundWebhookEvent = z.infer<typeof OutboundWebhookEventSchema>;

/** Flat, Zapier / Make-friendly booking snapshot. */
export const WebhookBookingSchema = z.object({
  id: z.uuid(),
  status: BookingStatusSchema,
  bookingMode: BookingModeSchema,
  serviceName: z.string().nullable(),
  resourceName: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  customerEmail: z.string().nullable(),
  estimatedValueMinor: z.number().int(),
  currency: z.string(),
  notes: z.string().nullable(),
});
export type WebhookBooking = z.infer<typeof WebhookBookingSchema>;

/** Exact JSON body POSTed to the tenant's endpoint (and signed byte-for-byte). */
export const OutboundWebhookBodySchema = z.object({
  event: OutboundWebhookEventSchema,
  deliveryId: z.uuid(),
  timestamp: z.iso.datetime(),
  booking: WebhookBookingSchema.optional(),
});
export type OutboundWebhookBody = z.infer<typeof OutboundWebhookBodySchema>;

export const OutboundWebhookJobPayloadSchema = z.object({
  tenantId: z.uuid(),
  deliveryId: z.uuid(),
  event: OutboundWebhookEventSchema,
  bookingId: z.uuid().optional(),
  payload: OutboundWebhookBodySchema,
  correlationId: z.string().min(1).max(128),
});
export type OutboundWebhookJobPayload = z.infer<typeof OutboundWebhookJobPayloadSchema>;
