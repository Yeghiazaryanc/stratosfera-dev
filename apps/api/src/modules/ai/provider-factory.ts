import type { RuntimeEnv } from '../../config/env';
import type { Logger } from '../../lib/logger';
import type { EmbeddingProvider } from './embedding-provider';
import type { LlmProvider } from './llm-provider';
import { MockEmbeddingProvider } from './mock-embedding-provider';
import { MockLlmProvider } from './mock-provider';
import { OpenAiEmbeddingProvider } from './openai-embedding-provider';
import { OpenAiLlmProvider } from './openai-provider';

/**
 * LLM_PROVIDER=mock → mock; LLM_PROVIDER=openai → OpenAI (key required);
 * unset → OpenAI when OPENAI_API_KEY is present, otherwise mock.
 */
export function createLlmProvider(env: RuntimeEnv, logger: Logger): LlmProvider {
  const wantsOpenAi =
    env.LLM_PROVIDER === 'openai' ||
    (env.LLM_PROVIDER === undefined && env.OPENAI_API_KEY !== undefined);
  if (wantsOpenAi) {
    if (env.OPENAI_API_KEY === undefined) {
      throw new Error('LLM_PROVIDER=openai requires OPENAI_API_KEY');
    }
    logger.info({ provider: 'openai' }, 'llm provider selected');
    return new OpenAiLlmProvider({ apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL });
  }
  logger.info(
    { provider: 'mock' },
    'llm provider selected (no OPENAI_API_KEY or LLM_PROVIDER=mock)',
  );
  return new MockLlmProvider();
}

/**
 * EMBEDDING_PROVIDER wins; otherwise follows LLM_PROVIDER; unset → OpenAI
 * when OPENAI_API_KEY is present, otherwise the deterministic mock.
 */
export function createEmbeddingProvider(env: RuntimeEnv, logger: Logger): EmbeddingProvider {
  const choice = env.EMBEDDING_PROVIDER ?? env.LLM_PROVIDER;
  const wantsOpenAi =
    choice === 'openai' || (choice === undefined && env.OPENAI_API_KEY !== undefined);
  if (wantsOpenAi) {
    if (env.OPENAI_API_KEY === undefined) {
      throw new Error('EMBEDDING_PROVIDER=openai requires OPENAI_API_KEY');
    }
    logger.info({ provider: 'openai' }, 'embedding provider selected');
    return new OpenAiEmbeddingProvider({
      apiKey: env.OPENAI_API_KEY,
      baseUrl: env.OPENAI_BASE_URL,
    });
  }
  logger.info({ provider: 'mock' }, 'embedding provider selected (deterministic mock)');
  return new MockEmbeddingProvider();
}
