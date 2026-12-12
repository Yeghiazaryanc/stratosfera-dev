import { randomUUID } from 'node:crypto';
import {
  type BookingDto,
  OUTBOUND_WEBHOOKS_QUEUE,
  OUTBOUND_WEBHOOK_MAX_ATTEMPTS,
  type OutboundWebhookBody,
  OutboundWebhookBodySchema,
  type OutboundWebhookEvent,
  type OutboundWebhookJobPayload,
  OutboundWebhookJobPayloadSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const OUTBOUND_WEBHOOK_JOB_NAME = 'outbound-webhook';

/** Deterministic id (BullMQ forbids ':' in custom ids). */
export function outboundWebhookJobId(deliveryId: string): string {
  return `wh-${deliveryId}`;
}

/**
 * Pure: the exact, Zapier / Make-friendly JSON body POSTed (and signed) for
 * an event. Built from the booking DTO at enqueue time so the event reflects
 * the state it announces.
 */
export function buildBookingWebhookBody(
  event: OutboundWebhookEvent,
  deliveryId: string,
  timestamp: Date,
  booking?: BookingDto,
): OutboundWebhookBody {
  return OutboundWebhookBodySchema.parse({
    event,
    deliveryId,
    timestamp: timestamp.toISOString(),
    ...(booking !== undefined && {
      booking: {
        id: booking.id,
        status: booking.status,
        bookingMode: booking.bookingMode,
        serviceName: booking.serviceName,
        resourceName: booking.resourceName,
        startAt: booking.startAt,
        endAt: booking.endAt,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        customerEmail: booking.customerEmail,
        estimatedValueMinor: booking.estimatedValueMinor,
        currency: booking.currency,
        notes: booking.notes,
      },
    }),
  });
}

export interface EnqueueWebhookInput {
  tenantId: string;
  event: Exclude<OutboundWebhookEvent, 'webhook.test'>;
  booking: BookingDto;
  correlationId: string;
}

/** Producer side of the `outbound-webhooks` queue. */
export interface OutboundWebhookScheduler {
  /** Returns the generated delivery id. */
  enqueue(input: EnqueueWebhookInput): Promise<string>;
  close(): Promise<void>;
}

export function createOutboundWebhookScheduler(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
  now?: () => Date;
}): OutboundWebhookScheduler {
  const now = options.now ?? (() => new Date());
  const queue = new Queue<OutboundWebhookJobPayload>(OUTBOUND_WEBHOOKS_QUEUE, {
    connection: options.connection,
    prefix: options.prefix,
  });
  queue.on('error', (err: Error) => {
    options.logger.warn(
      { err: { name: err.name, message: err.message }, queue: queue.name },
      'bullmq queue error',
    );
  });
  return {
    async enqueue(input) {
      const deliveryId = randomUUID();
      const payload = OutboundWebhookJobPayloadSchema.parse({
        tenantId: input.tenantId,
        deliveryId,
        event: input.event,
        bookingId: input.booking.id,
        payload: buildBookingWebhookBody(input.event, deliveryId, now(), input.booking),
        correlationId: input.correlationId,
      });
      await queue.add(OUTBOUND_WEBHOOK_JOB_NAME, payload, {
        jobId: outboundWebhookJobId(deliveryId),
        attempts: OUTBOUND_WEBHOOK_MAX_ATTEMPTS,
        backoff: { type: 'exponential', delay: 5_000 },
        // Bounded retention: the payload carries customer contact data.
        removeOnComplete: { age: 86_400, count: 1_000 },
        removeOnFail: { age: 7 * 86_400, count: 1_000 },
      });
      return deliveryId;
    },
    async close() {
      await queue.close();
    },
  };
}
