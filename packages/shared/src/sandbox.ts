import { z } from 'zod';
import { BookingActionTelemetrySchema } from './bookings';
import { LanguageCodeSchema } from './common';
import { KnowledgeCitationSchema } from './knowledge';
import { cursorPageSchema } from './pagination';

export const SenderTypeSchema = z.enum(['CUSTOMER', 'AI', 'AGENT', 'SYSTEM']);
export type SenderType = z.infer<typeof SenderTypeSchema>;

export const MessageContentTypeSchema = z.enum(['TEXT', 'IMAGE', 'AUDIO', 'DOCUMENT']);
export type MessageContentType = z.infer<typeof MessageContentTypeSchema>;

export const MessageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  senderType: SenderTypeSchema,
  contentType: MessageContentTypeSchema,
  body: z.string(),
  isAfterHours: z.boolean(),
  correlationId: z.string().nullable(),
  createdAt: z.string(),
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

export const DetectedLanguageSchema = z.enum([...LanguageCodeSchema.options, 'hy-translit']);
export type DetectedLanguage = z.infer<typeof DetectedLanguageSchema>;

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
});
export type Telemetry = z.infer<typeof TelemetrySchema>;

export const SendSandboxMessageResponseSchema = z.object({
  userMessage: MessageSchema,
  assistantMessage: MessageSchema,
  telemetry: TelemetrySchema,
});
export type SendSandboxMessageResponse = z.infer<typeof SendSandboxMessageResponseSchema>;
