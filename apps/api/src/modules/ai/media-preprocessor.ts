import { DEFAULT_MEDIA_FALLBACK_MESSAGE, type MessageContentType } from '@stratosfera/shared';

export type MediaKind = Exclude<MessageContentType, 'TEXT'>;

export interface MediaInput {
  contentType: MessageContentType;
  body: string;
}

export type MediaPreprocessResult =
  | { kind: 'pass'; text: string }
  | { kind: 'fallback'; text: string; reason: 'vision_disabled' | 'adapter_unavailable' };

/** Phase 2/4 extension point: Vision (IMAGE/DOCUMENT) and Whisper (AUDIO) adapters. */
export interface MediaAdapter {
  /** Converts media into text the LLM can reason about (caption, transcript, OCR). */
  toText(input: MediaInput, signal: AbortSignal): Promise<string>;
}

export interface MediaPreprocessor {
  preprocess(
    input: MediaInput,
    config: { visionEnabled: boolean },
    signal: AbortSignal,
  ): Promise<MediaPreprocessResult>;
}

export interface MediaPreprocessorOptions {
  adapters?: Partial<Record<MediaKind, MediaAdapter>>;
  fallbackMessage?: string;
}

/**
 * Text passes through untouched. Media is converted by a registered adapter
 * when vision/media is enabled; otherwise a polite, configurable fallback is
 * returned and the LLM is not called.
 */
export function createMediaPreprocessor(options: MediaPreprocessorOptions = {}): MediaPreprocessor {
  const adapters = options.adapters ?? {};
  const fallbackText = options.fallbackMessage ?? DEFAULT_MEDIA_FALLBACK_MESSAGE;
  return {
    async preprocess(input, config, signal) {
      if (input.contentType === 'TEXT') return { kind: 'pass', text: input.body };
      if (!config.visionEnabled) {
        return { kind: 'fallback', text: fallbackText, reason: 'vision_disabled' };
      }
      const adapter = adapters[input.contentType];
      if (adapter === undefined) {
        return { kind: 'fallback', text: fallbackText, reason: 'adapter_unavailable' };
      }
      return { kind: 'pass', text: await adapter.toText(input, signal) };
    },
  };
}
