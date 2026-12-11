import type { LanguageCode } from '@stratosfera/shared';
import { z } from 'zod';
import { detectLanguage, replyLanguage } from './language';
import {
  LLM_TIMEOUT_MS,
  type LlmGenerateInput,
  type LlmGenerateOutput,
  type LlmProvider,
  LlmProviderError,
  type LlmToolResult,
  MAX_TOOL_ROUNDS,
} from './llm-provider';
import { estimateCostUsdMicros } from './pricing';

const ToolCallSchema = z.object({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.object({ name: z.string().min(1), arguments: z.string() }),
});

const ChatCompletionSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable(),
          tool_calls: z.array(ToolCallSchema).optional(),
        }),
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
  }),
});
type ChatCompletion = z.infer<typeof ChatCompletionSchema>;
type ToolCall = z.infer<typeof ToolCallSchema>;

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Used only if the model still returns no text after the final tool-free call. */
const EMPTY_REPLY_FALLBACK: Readonly<Record<LanguageCode, string>> = {
  hy: 'Կներեք, չհասցրի ավարտել Ձեր հարցումը։ Մեր ադմինիստրատորը շուտով կկապվի Ձեզ հետ։',
  ru: 'Извините, не удалось завершить запрос. Наш администратор скоро свяжется с вами.',
  en: "Sorry, I couldn't finish that request. Our administrator will get back to you shortly.",
};

export interface OpenAiProviderOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/**
 * OpenAI Chat Completions over native fetch (no SDK), with the standard
 * `tools` / `tool_calls` loop (max MAX_TOOL_ROUNDS round-trips, one shared
 * abort signal, usage summed across rounds).
 */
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
    const messages: ChatMessage[] = [
      { role: 'system', content: input.systemPrompt },
      ...input.history.map((t) => ({ role: t.role, content: t.content })),
      { role: 'user', content: input.userMessage },
    ];
    let promptTokens = 0;
    let completionTokens = 0;
    let model = input.model;
    let toolRounds = 0;
    let text = '';

    const complete = async (withTools: boolean): Promise<ChatCompletion> => {
      const completion = await this.request(input, messages, withTools, combined, timeout, signal);
      promptTokens += completion.usage.prompt_tokens;
      completionTokens += completion.usage.completion_tokens;
      model = completion.model;
      return completion;
    };

    for (;;) {
      const canUseTools = input.tools !== undefined && toolRounds < MAX_TOOL_ROUNDS;
      const completion = await complete(canUseTools);
      const message = completion.choices[0]?.message;
      const calls = message?.tool_calls ?? [];
      if (calls.length === 0 || !canUseTools) {
        text = message?.content?.trim() ?? '';
        break;
      }
      toolRounds += 1;
      messages.push({ role: 'assistant', content: message?.content ?? null, tool_calls: calls });
      for (const call of calls) {
        const result = await this.runTool(input, call);
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
      if (toolRounds >= MAX_TOOL_ROUNDS) {
        // Round limit hit: one final completion WITHOUT tools forces a text answer.
        const final = await complete(false);
        text = final.choices[0]?.message.content?.trim() ?? '';
        break;
      }
    }

    const detectedLanguage = detectLanguage(input.userMessage);
    if (text === '') {
      if (toolRounds === 0) {
        throw new LlmProviderError('invalid_response', 'OpenAI returned an empty completion');
      }
      // Tools already ran (a booking may exist): never fail the turn, answer cleanly.
      text = EMPTY_REPLY_FALLBACK[replyLanguage(detectedLanguage)];
    }
    const cost = estimateCostUsdMicros(input.model, promptTokens, completionTokens);
    if (cost === null) {
      throw new LlmProviderError(
        'invalid_response',
        `No pricing configured for model ${input.model}`,
      );
    }
    return {
      text,
      detectedLanguage,
      model,
      promptTokens,
      completionTokens,
      estimatedCostUsdMicros: cost,
      latencyMs: Math.round(performance.now() - started),
      toolRounds,
    };
  }

  private async runTool(input: LlmGenerateInput, call: ToolCall): Promise<LlmToolResult> {
    if (input.tools === undefined) {
      return { ok: false, code: 'UNKNOWN_TOOL', message: 'No tools available' };
    }
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments);
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) throw err;
      return { ok: false, code: 'INVALID_ARGUMENTS', message: 'Arguments are not valid JSON' };
    }
    return input.tools.execute(call.function.name, args);
  }

  private async request(
    input: LlmGenerateInput,
    messages: readonly ChatMessage[],
    withTools: boolean,
    combined: AbortSignal,
    timeout: AbortSignal,
    signal: AbortSignal,
  ): Promise<ChatCompletion> {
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
          messages,
          ...(withTools &&
            input.tools !== undefined && {
              tools: input.tools.definitions.map((d) => ({
                type: 'function',
                function: { name: d.name, description: d.description, parameters: d.parameters },
              })),
              tool_choice: 'auto',
            }),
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
    return parsed.data;
  }
}
