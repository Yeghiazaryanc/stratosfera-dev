import { z } from 'zod';
import { IdempotencyKeySchema } from './bookings';
import { MetaChannelTypeSchema } from './meta';
import { MessageSchema, SenderTypeSchema } from './sandbox';
import { cursorPageSchema } from './pagination';

export const CONVERSATION_MODES = ['AI', 'HUMAN'] as const;
export const ConversationModeSchema = z.enum(CONVERSATION_MODES);
export type ConversationMode = z.infer<typeof ConversationModeSchema>;

export const HANDOFF_REASONS = [
  'manual_takeover',
  'coexistence_phone_reply',
  'ai_escalation',
  'human_reply_pause',
] as const;
export const HandoffReasonSchema = z.enum(HANDOFF_REASONS);
export type HandoffReason = z.infer<typeof HandoffReasonSchema>;

/**
 * How the AI is held back on a HUMAN conversation:
 * `timed` = auto-pause after a human reply (resumes at `aiPausedUntil`),
 * `permanent` = explicit takeover / escalation (resumes only via "Resume AI").
 */
export const AiPauseKindSchema = z.enum(['timed', 'permanent']);
export type AiPauseKind = z.infer<typeof AiPauseKindSchema>;

export const AI_RESUME_QUEUE = 'ai-resume';
export const AiResumeJobPayloadSchema = z.object({
  tenantId: z.uuid(),
  conversationId: z.uuid(),
  correlationId: z.string().min(1).max(200),
});
export type AiResumeJobPayload = z.infer<typeof AiResumeJobPayloadSchema>;

export const INBOX_MAX_LIMIT = 50;
export const INBOX_DEFAULT_LIMIT = 20;
export const AGENT_MESSAGE_MAX_LENGTH = 4096;
/** Same limit as the CHECK on `messages.send_key` (migration 0016). */
export const AGENT_SEND_KEY_MAX_LENGTH = 128;
/**
 * Concurrent SSE streams kept per user (per API process). A new stream beyond
 * the cap replaces the user's oldest one instead of being rejected.
 */
export const INBOX_STREAM_MAX_PER_USER = 5;
/** Keepalive comment interval: short enough to spot dead sockets and beat idle proxy timeouts. */
export const INBOX_STREAM_KEEPALIVE_MS = 15_000;
/** SSE event sent to a stream closed to make room for a newer one; clients must not auto-reconnect. */
export const INBOX_STREAM_REPLACED_EVENT = 'replaced';

export const InboxContactSchema = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  channelType: MetaChannelTypeSchema,
});
export type InboxContact = z.infer<typeof InboxContactSchema>;

export const InboxConversationSchema = z.object({
  id: z.uuid(),
  channelType: MetaChannelTypeSchema,
  mode: ConversationModeSchema,
  handoffReason: HandoffReasonSchema.nullable(),
  handoffAt: z.string().nullable(),
  /** Timed pause end (ISO); null for AI mode and permanent handovers. */
  aiPausedUntil: z.string().nullable(),
  pauseKind: AiPauseKindSchema.nullable(),
  unreadCount: z.number().int().min(0),
  lastMessageAt: z.string(),
  lastCustomerMessageAt: z.string().nullable(),
  /** Whether a freeform (non-template) reply is still allowed by Meta. */
  canReplyFreeform: z.boolean(),
  lastMessagePreview: z.string().nullable(),
  lastMessageSenderType: SenderTypeSchema.nullable(),
  contact: InboxContactSchema,
});
export type InboxConversation = z.infer<typeof InboxConversationSchema>;

export const InboxConversationPageSchema = cursorPageSchema(InboxConversationSchema);
export type InboxConversationPage = z.infer<typeof InboxConversationPageSchema>;

const optionalTrimmed = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => (v === undefined || v === '' ? undefined : v));

export const InboxListQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(INBOX_MAX_LIMIT).default(INBOX_DEFAULT_LIMIT),
  channel: MetaChannelTypeSchema.optional(),
  mode: ConversationModeSchema.optional(),
  search: optionalTrimmed,
});
export type InboxListQuery = z.infer<typeof InboxListQuerySchema>;

export const InboxMessagesQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(INBOX_MAX_LIMIT).default(30),
});
export type InboxMessagesQuery = z.infer<typeof InboxMessagesQuerySchema>;

export const DeliveryStatusSchema = z.enum([
  'RECEIVED',
  'QUEUED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
]);

export const InboxMessageSchema = MessageSchema.extend({
  deliveryStatus: DeliveryStatusSchema,
  /** Staff member who sent an AGENT message from the Inbox (null for phone replies). */
  senderName: z.string().nullable(),
});
export type InboxMessage = z.infer<typeof InboxMessageSchema>;

export const InboxMessagePageSchema = cursorPageSchema(InboxMessageSchema);
export type InboxMessagePage = z.infer<typeof InboxMessagePageSchema>;

export const SetConversationModeRequestSchema = z.object({ mode: ConversationModeSchema });
export type SetConversationModeRequest = z.infer<typeof SetConversationModeRequestSchema>;

export const SendAgentMessageRequestSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, { error: 'Message cannot be empty' })
    .max(AGENT_MESSAGE_MAX_LENGTH),
  /** One key per message the agent means to send; a repeat with it never sends twice. */
  idempotencyKey: IdempotencyKeySchema.max(AGENT_SEND_KEY_MAX_LENGTH).optional(),
});
export type SendAgentMessageRequest = z.infer<typeof SendAgentMessageRequestSchema>;

export const SendAgentMessageResponseSchema = z.object({
  message: InboxMessageSchema,
  conversation: InboxConversationSchema,
});
export type SendAgentMessageResponse = z.infer<typeof SendAgentMessageResponseSchema>;

export const InboxSummarySchema = z.object({
  unreadTotal: z.number().int().min(0),
  needsHuman: z.number().int().min(0),
});
export type InboxSummary = z.infer<typeof InboxSummarySchema>;

/** SSE payloads carry ids only (no PII): clients refetch through the authenticated API. */
export const INBOX_EVENT_TYPES = [
  'message.created',
  'conversation.updated',
  'channels.updated',
] as const;
export const InboxStreamEventSchema = z.object({
  type: z.enum(INBOX_EVENT_TYPES),
  conversationId: z.uuid().nullable(),
  at: z.string(),
});
export type InboxStreamEvent = z.infer<typeof InboxStreamEventSchema>;
