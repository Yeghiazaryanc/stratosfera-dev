import { z } from 'zod';

export const ENGAGEMENT_QUEUE = 'engagement-jobs';

/** Meta's customer-service window is 24h; stay safely inside it. */
export const FOLLOW_UP_MAX_WINDOW_MS = 23.5 * 60 * 60 * 1000;
/** Review Booster fires this long after the appointment ends. */
export const REVIEW_BOOSTER_DELAY_MS = 2 * 60 * 60 * 1000;

const CorrelationIdSchema = z.string().min(1).max(128);

export const FollowUpJobPayloadSchema = z.object({
  kind: z.literal('follow_up'),
  tenantId: z.uuid(),
  conversationId: z.uuid(),
  /** Customer message that asked about price / services / availability. */
  triggerMessageId: z.uuid(),
  triggerAt: z.iso.datetime(),
  correlationId: CorrelationIdSchema,
});
export type FollowUpJobPayload = z.infer<typeof FollowUpJobPayloadSchema>;

export const ReviewJobPayloadSchema = z.object({
  kind: z.literal('review'),
  tenantId: z.uuid(),
  bookingId: z.uuid(),
  /** `endAt` at scheduling time; a reschedule makes the job stale. */
  endAt: z.iso.datetime(),
  correlationId: CorrelationIdSchema,
});
export type ReviewJobPayload = z.infer<typeof ReviewJobPayloadSchema>;

export const EngagementJobPayloadSchema = z.discriminatedUnion('kind', [
  FollowUpJobPayloadSchema,
  ReviewJobPayloadSchema,
]);
export type EngagementJobPayload = z.infer<typeof EngagementJobPayloadSchema>;
