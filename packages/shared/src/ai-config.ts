import { z } from 'zod';
import { BookingModeSchema } from './bookings';
import { BusinessHoursSchema, TimeOfDaySchema } from './business-hours';
import { LanguageCodeSchema, nonEmptyPatch } from './common';

export const TONES_OF_VOICE = [
  'friendly_professional',
  'formal',
  'warm_casual',
  'concise',
] as const;
export const ToneOfVoiceSchema = z.enum(TONES_OF_VOICE);
export type ToneOfVoice = z.infer<typeof ToneOfVoiceSchema>;

export const TONE_LABELS: Readonly<Record<ToneOfVoice, string>> = {
  friendly_professional: 'Friendly & professional',
  formal: 'Formal',
  warm_casual: 'Warm & casual',
  concise: 'Short & concise',
};

export const LLM_MODELS = ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'] as const;
export const LlmModelSchema = z.enum(LLM_MODELS);
export type LlmModel = z.infer<typeof LlmModelSchema>;

/** OpenAI TTS voices (mirrors CHECK `chk_ai_configs_voice_id`). */
export const TTS_VOICE_IDS = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer',
  'verse',
] as const;
export const TtsVoiceSchema = z.enum(TTS_VOICE_IDS);
export type TtsVoice = z.infer<typeof TtsVoiceSchema>;

/** Reply languages voice replies are synthesized for in production channels. */
export const BOOKING_BUFFER_MAX_MINUTES = 120;

/**
 * Public map link: must parse as a URL whose protocol is exactly `http:` or
 * `https:` (rejects `javascript:`, `data:`, `file:` … that `z.url()` accepts).
 */
export const HttpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (value) => {
      if (!URL.canParse(value)) return false;
      const { protocol } = new URL(value);
      return protocol === 'http:' || protocol === 'https:';
    },
    { error: 'Enter a valid http(s) link' },
  );

export const AiConfigSchema = z.object({
  personaName: z.string(),
  toneOfVoice: ToneOfVoiceSchema,
  systemPromptOverride: z.string().nullable(),
  supportedLanguages: z.array(LanguageCodeSchema),
  businessHours: BusinessHoursSchema,
  fallbackMessage: z.string().nullable(),
  visionEnabled: z.boolean(),
  llmModel: z.string(),
  temperature: z.number(),
  maxTokensPerReply: z.number().int(),
  monthlyTokenBudget: z.number().int(),
  bookingMode: BookingModeSchema,
  bookingBufferMinutes: z.number().int(),
  checkInTime: z.string(),
  checkOutTime: z.string(),
  businessAddress: z.string().nullable(),
  googleMapsUrl: z.string().nullable(),
  voiceReplyEnabled: z.boolean(),
  voiceId: z.string(),
  smartFollowUpEnabled: z.boolean(),
  followUpDelayMinutes: z.number().int(),
  reviewBoosterEnabled: z.boolean(),
  reviewUrl: z.string().nullable(),
  updatedAt: z.string(),
});
export type AiConfig = z.infer<typeof AiConfigSchema>;

export const AiConfigResponseSchema = z.object({
  config: AiConfigSchema,
  usage: z.object({ monthTokensUsed: z.number().int() }),
});
export type AiConfigResponse = z.infer<typeof AiConfigResponseSchema>;

export const UpdateAiConfigRequestSchema = nonEmptyPatch(
  z.object({
    personaName: z.string().trim().min(1).max(60).optional(),
    toneOfVoice: ToneOfVoiceSchema.optional(),
    systemPromptOverride: z.string().trim().max(4000).nullable().optional(),
    supportedLanguages: z
      .array(LanguageCodeSchema)
      .min(1, { error: 'Select at least one language' })
      .refine((langs) => new Set(langs).size === langs.length, { error: 'Duplicate language' })
      .optional(),
    businessHours: BusinessHoursSchema.optional(),
    fallbackMessage: z.string().trim().max(1000).nullable().optional(),
    visionEnabled: z.boolean().optional(),
    llmModel: LlmModelSchema.optional(),
    temperature: z.number().min(0).max(1).optional(),
    maxTokensPerReply: z.number().int().min(50).max(2000).optional(),
    monthlyTokenBudget: z.number().int().min(0).max(1_000_000_000).optional(),
    bookingMode: BookingModeSchema.optional(),
    bookingBufferMinutes: z.number().int().min(0).max(BOOKING_BUFFER_MAX_MINUTES).optional(),
    checkInTime: TimeOfDaySchema.optional(),
    checkOutTime: TimeOfDaySchema.optional(),
    businessAddress: z.string().trim().max(300).nullable().optional(),
    googleMapsUrl: HttpUrlSchema.nullable().optional(),
    voiceReplyEnabled: z.boolean().optional(),
    voiceId: TtsVoiceSchema.optional(),
    smartFollowUpEnabled: z.boolean().optional(),
    followUpDelayMinutes: z
      .number()
      .int()
      .min(5, { error: 'Minimum 5 minutes' })
      .max(1440, { error: 'Maximum 24 hours' })
      .optional(),
    reviewBoosterEnabled: z.boolean().optional(),
    reviewUrl: HttpUrlSchema.nullable().optional(),
  }),
);
export type UpdateAiConfigRequest = z.infer<typeof UpdateAiConfigRequestSchema>;

export const DEFAULT_MEDIA_FALLBACK_MESSAGE =
  'Thanks for sending this! I can only read text messages for now — could you describe your request in a message?';

export const TTS_LANGUAGES = ['en', 'ru', 'es', 'pt', 'ar'] as const;

export const FOLLOW_UP_DELAY_MIN_MINUTES = 5;
export const FOLLOW_UP_DELAY_MAX_MINUTES = 1440;
export const FOLLOW_UP_DEFAULT_DELAY_MINUTES = 120;
