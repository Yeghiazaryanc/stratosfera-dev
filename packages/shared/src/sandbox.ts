import { z } from 'zod';
import { BookingActionTelemetrySchema } from './bookings';
import { LanguageCodeSchema } from './common';
import { KnowledgeCitationSchema } from './knowledge';
import { cursorPageSchema } from './pagination';

export const SenderTypeSchema = z.enum(['CUSTOMER', 'AI', 'AGENT', 'SYSTEM']);
export type SenderType = z.infer<typeof SenderTypeSchema>;

export const MessageContentTypeSchema = z.enum(['TEXT', 'IMAGE', 'AUDIO', 'DOCUMENT']);
export type MessageContentType = z.infer<typeof MessageContentTypeSchema>;

export const MediaKindSchema = z.enum(['IMAGE', 'AUDIO']);
export type MediaKind = z.infer<typeof MediaKindSchema>;

/** Attachment of a message; `url` is an authenticated same-origin API path. */
export const MessageMediaSchema = z.object({
  kind: MediaKindSchema,
  mimeType: z.string(),
  /** STT transcript (audio) or Vision summary (image); null until processed. */
  transcript: z.string().nullable(),
  url: z.string(),
});
export type MessageMedia = z.infer<typeof MessageMediaSchema>;

export const MessageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  senderType: SenderTypeSchema,
  contentType: MessageContentTypeSchema,
  body: z.string(),
  isAfterHours: z.boolean(),
  correlationId: z.string().nullable(),
  createdAt: z.string(),
  media: MessageMediaSchema.nullable().default(null),
  isVoiceReply: z.boolean().default(false),
});
export type MessageDto = z.infer<typeof MessageSchema>;

export const MessagePageSchema = cursorPageSchema(MessageSchema);
export type MessagePage = z.infer<typeof MessagePageSchema>;

export const SandboxConversationSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  lastMessageAt: z.string(),
  lastMessagePreview: z.string().nullable(),
});
export type SandboxConversation = z.infer<typeof SandboxConversationSchema>;

export const SandboxConversationListSchema = z.object({
  items: z.array(SandboxConversationSchema),
});

export const SANDBOX_MESSAGE_MAX_LENGTH = 4000;

export const SendSandboxMessageRequestSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, { error: 'Message cannot be empty' })
    .max(SANDBOX_MESSAGE_MAX_LENGTH),
  contentType: MessageContentTypeSchema.default('TEXT'),
});
export type SendSandboxMessageRequest = z.infer<typeof SendSandboxMessageRequestSchema>;

export const LlmProviderNameSchema = z.enum(['openai', 'mock', 'none']);
export type LlmProviderName = z.infer<typeof LlmProviderNameSchema>;

/**
 * Language of a customer message: `hy` / `ru` / `ar` / `en` when confidently
 * detected, `hy-translit` for Armenian in Latin letters, `auto` for any other
 * language (FR / DE / ES / IT / PT, …) — the AI mirrors it, never forcing EN.
 */
export const DetectedLanguageSchema = z.enum([
  ...LanguageCodeSchema.options,
  'hy-translit',
  'ar',
  'auto',
]);
export type DetectedLanguage = z.infer<typeof DetectedLanguageSchema>;

export const MediaProviderModeSchema = z.enum(['openai', 'mock']);
export type MediaProviderMode = z.infer<typeof MediaProviderModeSchema>;

export const MediaTelemetrySchema = z.object({
  inputType: MediaKindSchema.optional(),
  transcript: z.string().optional(),
  visionSummary: z.string().optional(),
  voiceReplyGenerated: z.boolean().optional(),
  providerMode: MediaProviderModeSchema.optional(),
});
export type MediaTelemetry = z.infer<typeof MediaTelemetrySchema>;

export const TelemetrySchema = z.object({
  provider: LlmProviderNameSchema,
  model: z.string(),
  latencyMs: z.number().int(),
  promptTokens: z.number().int(),
  completionTokens: z.number().int(),
  totalTokens: z.number().int(),
  estimatedCostUsdMicros: z.number().int(),
  isAfterHours: z.boolean(),
  detectedLanguage: DetectedLanguageSchema,
  mediaFallback: z.boolean(),
  monthTokensUsed: z.number().int(),
  monthlyTokenBudget: z.number().int(),
  correlationId: z.string(),
  /** Knowledge-base chunks injected into the prompt (empty when none matched). */
  citations: z.array(KnowledgeCitationSchema).default([]),
  /** Last booking tool action of this turn (absent when no booking tool ran). */
  bookingAction: BookingActionTelemetrySchema.optional(),
  /** Vision / STT / TTS details of a multimodal turn. */
  media: MediaTelemetrySchema.optional(),
});
export type Telemetry = z.infer<typeof TelemetrySchema>;

export const SendSandboxMessageResponseSchema = z.object({
  userMessage: MessageSchema,
  assistantMessage: MessageSchema,
  telemetry: TelemetrySchema,
});
export type SendSandboxMessageResponse = z.infer<typeof SendSandboxMessageResponseSchema>;

// ------------------------------------------------------------------
// Multimodal sandbox messages (multipart upload)
// ------------------------------------------------------------------

export const SANDBOX_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const SANDBOX_AUDIO_MAX_BYTES = 10 * 1024 * 1024;

export const SANDBOX_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const SANDBOX_AUDIO_MIME_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/wav',
  'audio/mp4',
] as const;
export const SandboxMediaMimeSchema = z.enum([
  ...SANDBOX_IMAGE_MIME_TYPES,
  ...SANDBOX_AUDIO_MIME_TYPES,
]);
export type SandboxMediaMime = z.infer<typeof SandboxMediaMimeSchema>;

/** Text fields of `POST /sandbox/conversations/:id/media` (multipart). */
export const SendSandboxMediaFieldsSchema = z.object({
  text: z.string().trim().max(SANDBOX_MESSAGE_MAX_LENGTH).optional(),
  /** Sandbox preview: synthesize a voice reply even if voice replies are off. */
  voiceReply: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type SendSandboxMediaFields = z.infer<typeof SendSandboxMediaFieldsSchema>;
