/** USD micros (1 USD = 1_000_000) per 1M tokens. Integer math only. */
export interface ModelPricing {
  inputMicrosPerMTok: number;
  outputMicrosPerMTok: number;
}

export const MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  'gpt-4o-mini': { inputMicrosPerMTok: 150_000, outputMicrosPerMTok: 600_000 },
  'gpt-4.1-mini': { inputMicrosPerMTok: 400_000, outputMicrosPerMTok: 1_600_000 },
  'gpt-4o': { inputMicrosPerMTok: 2_500_000, outputMicrosPerMTok: 10_000_000 },
};

/**
 * Estimated cost in USD micros, rounded up. Returns `null` for an unpriced
 * model so callers decide explicitly how to handle it.
 */
export function estimateCostUsdMicros(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number | null {
  const pricing = MODEL_PRICING[model];
  if (pricing === undefined) return null;
  const numerator =
    promptTokens * pricing.inputMicrosPerMTok + completionTokens * pricing.outputMicrosPerMTok;
  return Math.ceil(numerator / 1_000_000);
}

/** Speech pricing approximations in USD micros (no token usage is returned for these). */
export const AUDIO_PRICING = {
  /** gpt-4o-mini-transcribe ≈ $0.003 / minute. */
  sttMicrosPerMinute: 3_000,
  /** gpt-4o-mini-tts ≈ $0.015 / minute ≈ $12 / 1M chars → 12 micros / char. */
  ttsMicrosPerChar: 12,
} as const;
