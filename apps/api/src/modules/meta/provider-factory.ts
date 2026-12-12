import { resolveMetaMode } from '../../config/env';
import type { Logger } from '../../lib/logger';
import { GraphMetaProvider } from './graph-meta-provider';
import type { MetaProvider } from './meta-provider';
import { MockMetaProvider } from './mock-meta-provider';

export interface MetaEnv {
  META_PROVIDER?: 'graph' | 'mock' | undefined;
  META_APP_ID?: string | undefined;
  META_APP_SECRET?: string | undefined;
  META_GRAPH_API_VERSION: string;
}

/** META_PROVIDER=graph|mock; unset → graph when app id + secret are configured. */
export function createMetaProvider(env: MetaEnv, logger: Logger): MetaProvider {
  if (resolveMetaMode(env) === 'graph') {
    if (env.META_APP_ID === undefined || env.META_APP_SECRET === undefined) {
      throw new Error('META_PROVIDER=graph requires META_APP_ID and META_APP_SECRET');
    }
    logger.info(
      { provider: 'graph', version: env.META_GRAPH_API_VERSION },
      'meta provider selected',
    );
    return new GraphMetaProvider({
      appId: env.META_APP_ID,
      appSecret: env.META_APP_SECRET,
      graphApiVersion: env.META_GRAPH_API_VERSION,
    });
  }
  logger.info({ provider: 'mock' }, 'meta provider selected (deterministic mock)');
  return new MockMetaProvider({ logger });
}
