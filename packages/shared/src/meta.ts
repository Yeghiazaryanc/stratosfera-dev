import { z } from 'zod';

/** BullMQ queue fed by the signed Meta webhook (one job per normalized event). */
export const META_INBOUND_QUEUE = 'meta-inbound';
/** BullMQ queue of debounced (batched) omnichannel AI replies. */
export const AI_REPLY_DEBOUNCE_QUEUE = 'ai-reply-debounce';

/** Timed AI pause after a human reply (Live Inbox or phone/IG echo), in minutes. */
export const HUMAN_REPLY_PAUSE_MIN_MINUTES = 30;
export const HUMAN_REPLY_PAUSE_MAX_MINUTES = 60;
export const HUMAN_REPLY_PAUSE_DEFAULT_MINUTES = 30;
export const HUMAN_REPLY_PAUSE_PRESETS = [30, 45, 60] as const;

/** Meta's customer-service window is 24h; freeform messages stay safely inside 23.5h. */
export const META_FREEFORM_WINDOW_MS = 23.5 * 60 * 60 * 1000;
/**
 * Echo events are processed this long after arrival so that our own Graph
 * sends have stored their `externalMessageId` before the echo is compared.
 */
export const META_ECHO_PROCESSING_DELAY_MS = 5_000;

export const MESSAGE_DEBOUNCE_MIN_SECONDS = 0;
export const MESSAGE_DEBOUNCE_MAX_SECONDS = 30;
export const MESSAGE_DEBOUNCE_DEFAULT_SECONDS = 12;

export const MetaChannelTypeSchema = z.enum(['WHATSAPP', 'INSTAGRAM']);
export type MetaChannelType = z.infer<typeof MetaChannelTypeSchema>;

export const MetaProviderModeSchema = z.enum(['graph', 'mock']);
export type MetaProviderMode = z.infer<typeof MetaProviderModeSchema>;

const ExternalIdSchema = z.string().min(1).max(256);

/** Where inbound media lives: WhatsApp gives a media id, Instagram a CDN URL. */
export const MetaInboundMediaSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('id'), mediaId: ExternalIdSchema }),
  z.object({ source: z.literal('url'), url: z.string().min(1).max(4096) }),
]);
export type MetaInboundMedia = z.infer<typeof MetaInboundMediaSchema>;

export const MetaInboundContentTypeSchema = z.enum(['TEXT', 'IMAGE', 'AUDIO']);
export type MetaInboundContentType = z.infer<typeof MetaInboundContentTypeSchema>;

const MetaEventBaseShape = {
  channelType: MetaChannelTypeSchema,
  /** WhatsApp `phone_number_id` or Instagram business account id. */
  accountId: ExternalIdSchema,
  externalMessageId: ExternalIdSchema,
  timestamp: z.iso.datetime(),
  contentType: MetaInboundContentTypeSchema,
  text: z.string().max(8_000),
};

export const NormalizedMetaEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('customer_message'),
    ...MetaEventBaseShape,
    /** WhatsApp `wa_id` or Instagram-scoped user id. */
    from: ExternalIdSchema,
    profileName: z.string().max(256).nullable(),
    media: MetaInboundMediaSchema.nullable(),
  }),
  z.object({
    /** Our own outbound message or a reply the business sent from its phone / IG app. */
    kind: z.literal('echo'),
    ...MetaEventBaseShape,
    recipientId: ExternalIdSchema,
  }),
]);
export type NormalizedMetaEvent = z.infer<typeof NormalizedMetaEventSchema>;
export type CustomerMessageEvent = Extract<NormalizedMetaEvent, { kind: 'customer_message' }>;
export type EchoEvent = Extract<NormalizedMetaEvent, { kind: 'echo' }>;

const CorrelationIdSchema = z.string().min(1).max(128);

export const MetaInboundJobPayloadSchema = z.object({
  event: NormalizedMetaEventSchema,
  correlationId: CorrelationIdSchema,
  /**
   * Strictly increasing ingest time (per API process). Becomes the message's
   * `createdAt`, so a burst keeps its arrival order even though jobs are
   * processed concurrently and retried.
   */
  receivedAt: z.iso.datetime().optional(),
});
export type MetaInboundJobPayload = z.infer<typeof MetaInboundJobPayloadSchema>;

export const DebounceJobPayloadSchema = z.object({
  tenantId: z.uuid(),
  conversationId: z.uuid(),
  generation: z.number().int().positive(),
  correlationId: CorrelationIdSchema,
});
export type DebounceJobPayload = z.infer<typeof DebounceJobPayloadSchema>;

/** BullMQ queue of the repeatable sweep that re-enqueues lost AI turns. */
export const AI_TURN_SWEEP_QUEUE = 'ai-turn-sweep';
export const AI_TURN_SWEEP_JOB = 'ai-turn-sweep-tick';
export const AI_TURN_SWEEP_INTERVAL_MS = 30_000;

export const AiTurnSweepPayloadSchema = z.object({ correlationId: CorrelationIdSchema });
export type AiTurnSweepPayload = z.infer<typeof AiTurnSweepPayloadSchema>;

/** What an AI turn did; `booking` and `escalation` replies survive a newer message. */
export const AiTurnKindSchema = z.enum(['reply', 'booking', 'escalation']);
export type AiTurnKind = z.infer<typeof AiTurnKindSchema>;

/**
 * Send intent of one AI turn. `SEND_ATTEMPTED` is stored before the Graph call;
 * a retry that finds it cannot know the outcome and must not resend.
 */
export const AiTurnStatusSchema = z.enum([
  'READY',
  'SEND_ATTEMPTED',
  'SENT',
  'AMBIGUOUS',
  'FAILED',
  'CANCELLED',
]);
export type AiTurnStatus = z.infer<typeof AiTurnStatusSchema>;
