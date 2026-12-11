import type { KNOWLEDGE_EMBEDDING_DIMENSIONS } from '@stratosfera/shared';

export const EMBEDDING_TIMEOUT_MS = 20_000;
export const EMBEDDING_BATCH_SIZE = 64;

export interface EmbeddingResult {
  /** One L2-normalised vector per input text, in input order. */
  embeddings: number[][];
  totalTokens: number;
}

export interface EmbeddingProvider {
  readonly name: 'openai' | 'mock';
  readonly dimensions: typeof KNOWLEDGE_EMBEDDING_DIMENSIONS;
  /** Cosine-similarity floor below which a vector hit is treated as unrelated. */
  readonly minRelevantSimilarity: number;
  embed(texts: readonly string[], signal: AbortSignal): Promise<EmbeddingResult>;
}
