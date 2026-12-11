import type { ApiEnv } from '../../config/env';
import type { Logger } from '../../lib/logger';
import type { LlmProvider } from './llm-provider';
import { MockLlmProvider } from './mock-provider';
import { OpenAiLlmProvider } from './openai-provider';

/**
 * LLM_PROVIDER=mock → mock; LLM_PROVIDER=openai → OpenAI (key required);
 * unset → OpenAI when OPENAI_API_KEY is present, otherwise mock.
 */
export function createLlmProvider(env: ApiEnv, logger: Logger): LlmProvider {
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
