import { z } from 'zod';
import { detectLanguage } from './language';
import {
  LLM_TIMEOUT_MS,
  type LlmGenerateInput,
  type LlmGenerateOutput,
  type LlmProvider,
  LlmProviderError,
} from './llm-provider';
import { estimateCostUsdMicros } from './pricing';

const ChatCompletionSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});

export interface OpenAiProviderOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/** OpenAI Chat Completions over native fetch (no SDK). */
export class OpenAiLlmProvider implements LlmProvider {
  readonly name = 'openai' as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: OpenAiProviderOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? LLM_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async generateReply(input: LlmGenerateInput, signal: AbortSignal): Promise<LlmGenerateOutput> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    const started = performance.now();

    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: input.model,
          temperature: input.temperature,
          max_tokens: input.maxTokens,
          messages: [
            { role: 'system', content: input.systemPrompt },
            ...input.history.map((t) => ({ role: t.role, content: t.content })),
            { role: 'user', content: input.userMessage },
          ],
        }),
        signal: combined,
      });
    } catch (err: unknown) {
      if (timeout.aborted) {
        throw new LlmProviderError(
          'timeout',
          `OpenAI request timed out after ${String(this.timeoutMs)}ms`,
          { cause: err },
        );
      }
      if (signal.aborted)
        throw new LlmProviderError('aborted', 'OpenAI request aborted', { cause: err });
      throw new LlmProviderError('network', 'OpenAI request failed', { cause: err });
    }

    if (!response.ok) {
      // Drain the body so the socket is released; its content is not logged (may echo input).
      await response.body?.cancel();
      throw new LlmProviderError(
        response.status === 429 ? 'rate_limited' : 'http_error',
        `OpenAI responded with HTTP ${String(response.status)}`,
        { httpStatus: response.status },
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (err: unknown) {
      throw new LlmProviderError('invalid_response', 'OpenAI returned non-JSON body', {
        cause: err,
      });
    }
    const parsed = ChatCompletionSchema.safeParse(json);
    if (!parsed.success) {
      throw new LlmProviderError('invalid_response', 'OpenAI response failed schema validation', {
        cause: parsed.error,
      });
    }
    const text = parsed.data.choices[0]?.message.content?.trim() ?? '';
    if (text === '') {
      throw new LlmProviderError('invalid_response', 'OpenAI returned an empty completion');
    }
    const promptTokens = parsed.data.usage.prompt_tokens;
    const completionTokens = parsed.data.usage.completion_tokens;
    const cost = estimateCostUsdMicros(input.model, promptTokens, completionTokens);
    if (cost === null) {
      throw new LlmProviderError(
        'invalid_response',
        `No pricing configured for model ${input.model}`,
      );
    }
    return {
      text,
      detectedLanguage: detectLanguage(input.userMessage),
      model: parsed.data.model,
      promptTokens,
      completionTokens,
      estimatedCostUsdMicros: cost,
      latencyMs: Math.round(performance.now() - started),
    };
  }
}
