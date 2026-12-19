import type { MediaProviderMode } from '@stratosfera/shared';

/**
 * Pluggable Vision / speech-to-text / text-to-speech. Every call runs
 * strictly outside DB transactions with a hard timeout.
 */

export const MEDIA_TIMEOUT_MS = 20_000;

export interface MediaTokenUsage {
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsdMicros: number;
}

export interface AnalyzeImageInput {
  imageBuffer: Buffer;
  mimeType: string;
  /** Task instructions (e.g. "match against this price list…"). */
  prompt: string;
  /** Preferred description language (`hy`, `ru`, `en`, …). */
  languageHint: string;
}

export interface AnalyzeImageOutput {
  description: string;
  tokenUsage: MediaTokenUsage;
}

export interface TranscribeAudioInput {
  audioBuffer: Buffer;
  mimeType: string;
  filename: string;
}

export interface TranscribeAudioOutput {
  transcript: string;
  /** ISO 639-1 code when known. */
  detectedLanguage: string | null;
  durationSec: number | null;
}

export interface SynthesizeSpeechInput {
  text: string;
  voice: string;
  /** Language tag of the text, or `null` when undetermined (speak the text's own language). */
  language: string | null;
}

export interface SynthesizeSpeechOutput {
  audioBuffer: Buffer;
  mimeType: 'audio/mpeg' | 'audio/wav';
  durationSec: number | null;
}

export interface MediaProvider {
  readonly mode: MediaProviderMode;
  analyzeImage(input: AnalyzeImageInput, signal: AbortSignal): Promise<AnalyzeImageOutput>;
  transcribeAudio(input: TranscribeAudioInput, signal: AbortSignal): Promise<TranscribeAudioOutput>;
  synthesizeSpeech(
    input: SynthesizeSpeechInput,
    signal: AbortSignal,
  ): Promise<SynthesizeSpeechOutput>;
}

export type MediaProviderErrorKind = 'timeout' | 'http' | 'invalid_response' | 'network';

export class MediaProviderError extends Error {
  readonly kind: MediaProviderErrorKind;
  readonly httpStatus: number | undefined;

  constructor(
    kind: MediaProviderErrorKind,
    message: string,
    options: { cause?: unknown; httpStatus?: number } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'MediaProviderError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
  }
}

/** TTS input ceiling (OpenAI accepts 4096 chars). */
export const TTS_MAX_INPUT_CHARS = 4_000;
