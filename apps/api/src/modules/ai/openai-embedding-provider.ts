import { KNOWLEDGE_EMBEDDING_DIMENSIONS } from '@stratosfera/shared';
import { z } from 'zod';
import {
  EMBEDDING_BATCH_SIZE,
  EMBEDDING_TIMEOUT_MS,
  type EmbeddingProvider,
  type EmbeddingResult,
} from './embedding-provider';
import { LlmProviderError } from './llm-provider';

export const OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';

const EmbeddingResponseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()).length(KNOWLEDGE_EMBEDDING_DIMENSIONS),
    }),
  ),
  usage: z.object({ total_tokens: z.number().int().nonnegative() }),
});

export interface OpenAiEmbeddingProviderOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  batchSize?: number;
  fetchFn?: typeof fetch;
}

/** OpenAI `/v1/embeddings` (`text-embedding-3-small`, 1536 dims) over native fetch. */
export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'openai' as const;
  readonly dimensions = KNOWLEDGE_EMBEDDING_DIMENSIONS;
  readonly minRelevantSimilarity = 0.25;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly batchSize: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: OpenAiEmbeddingProviderOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? EMBEDDING_TIMEOUT_MS;
    this.batchSize = Math.min(options.batchSize ?? EMBEDDING_BATCH_SIZE, EMBEDDING_BATCH_SIZE);
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async embed(texts: readonly string[], signal: AbortSignal): Promise<EmbeddingResult> {
    const embeddings: number[][] = [];
    let totalTokens = 0;
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      const result = await this.embedBatch(batch, signal);
      embeddings.push(...result.embeddings);
      totalTokens += result.totalTokens;
    }
    return { embeddings, totalTokens };
  }

  private async embedBatch(
    batch: readonly string[],
    signal: AbortSignal,
  ): Promise<EmbeddingResult> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: OPENAI_EMBEDDING_MODEL, input: batch }),
        signal: combined,
      });
    } catch (err: unknown) {
      if (timeout.aborted) {
        throw new LlmProviderError('timeout', 'OpenAI embeddings request timed out', {
          cause: err,
        });
      }
      if (signal.aborted) {
        throw new LlmProviderError('aborted', 'OpenAI embeddings request aborted', { cause: err });
      }
      throw new LlmProviderError('network', 'OpenAI embeddings request failed', { cause: err });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new LlmProviderError(
        response.status === 429 ? 'rate_limited' : 'http_error',
        `OpenAI embeddings responded with HTTP ${String(response.status)}`,
        { httpStatus: response.status },
      );
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch (err: unknown) {
      throw new LlmProviderError('invalid_response', 'OpenAI embeddings returned non-JSON', {
        cause: err,
      });
    }
    const parsed = EmbeddingResponseSchema.safeParse(json);
    if (!parsed.success || parsed.data.data.length !== batch.length) {
      throw new LlmProviderError('invalid_response', 'OpenAI embeddings failed schema validation', {
        ...(!parsed.success && { cause: parsed.error }),
      });
    }
    const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index);
    return {
      embeddings: ordered.map((d) => d.embedding),
      totalTokens: parsed.data.usage.total_tokens,
    };
  }
}
