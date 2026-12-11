import { KNOWLEDGE_EMBEDDING_DIMENSIONS, hashEmbedding } from '@stratosfera/shared';
import type { EmbeddingProvider, EmbeddingResult } from './embedding-provider';
import { LlmProviderError } from './llm-provider';
import { estimateTokens } from './mock-provider';

/**
 * Deterministic offline embeddings (feature hashing over HY / RU / EN words,
 * stems, char trigrams and transliterations). Used when OPENAI_API_KEY is
 * unset or EMBEDDING_PROVIDER / LLM_PROVIDER=mock.
 */
export class MockEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'mock' as const;
  readonly dimensions = KNOWLEDGE_EMBEDDING_DIMENSIONS;
  readonly minRelevantSimilarity = 0.1;

  embed(texts: readonly string[], signal: AbortSignal): Promise<EmbeddingResult> {
    if (signal.aborted) {
      return Promise.reject(new LlmProviderError('aborted', 'Mock embedding aborted'));
    }
    return Promise.resolve({
      embeddings: texts.map((t) => hashEmbedding(t, this.dimensions)),
      totalTokens: texts.reduce((sum, t) => sum + estimateTokens(t), 0),
    });
  }
}
