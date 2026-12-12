import type { Server } from 'node:http';
import { disconnectPrisma, pingDatabase } from '@stratosfera/db';
import { createApp } from './app';
import { loadApiEnv } from './config/env';
import { createLogger, type Logger } from './lib/logger';
import { createRedisRateLimiter } from './lib/rate-limiter';
import { closeRedis, createBullConnection, createRedisClient, pingRedis } from './lib/redis';
import { createObjectStorage } from './lib/storage/factory';
import { createMediaPreprocessor } from './modules/ai/media-preprocessor';
import {
  createEmbeddingProvider,
  createLlmProvider,
  createMediaProvider,
} from './modules/ai/provider-factory';
import { createEngagementScheduler } from './modules/engagement/engagement-queue';
import { createIndexingQueue } from './modules/knowledge/indexing-queue';
import { createUrlFetcher } from './modules/knowledge/url-fetcher';
import { createTokenCipher, resolveTokenMasterSecret } from './lib/token-crypto';
import { createReminderScheduler } from './modules/bookings/reminder-queue';
import { createRedisOAuthStateStore } from './modules/calendar/oauth-state';
import { createCalendarProvider } from './modules/calendar/provider-factory';
import { createEmailProvider } from './modules/notifications/email-provider';
import { createWebhookDeliverer } from './modules/webhooks/outbound-webhook-delivery';
import { createOutboundWebhookScheduler } from './modules/webhooks/outbound-webhook-queue';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const env = loadApiEnv();
const logger = createLogger({ level: env.LOG_LEVEL });
const redis = createRedisClient(env.REDIS_URL, logger);
const queueConnection = createBullConnection(env.REDIS_URL, 'producer', logger);
const accessSecret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
const indexingQueue = createIndexingQueue({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const reminderScheduler = createReminderScheduler({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const engagementScheduler = createEngagementScheduler({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const outboundWebhookScheduler = createOutboundWebhookScheduler({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const app = createApp({
  logger,
  checks: {
    postgres: pingDatabase,
    redis: () => pingRedis(redis),
  },
  webOrigin: env.WEB_ORIGIN,
  accessSecret,
  secureCookies: env.NODE_ENV === 'production',
  rateLimiter: createRedisRateLimiter(redis),
  llmProvider: createLlmProvider(env, logger),
  mediaPreprocessor: createMediaPreprocessor(),
  mediaProvider: createMediaProvider(env, logger),
  embeddingProvider: createEmbeddingProvider(env, logger),
  objectStorage: createObjectStorage(env, logger, { uploadSecret: accessSecret }),
  indexingQueue,
  urlFetcher: createUrlFetcher(),
  calendarProvider: createCalendarProvider(env, logger),
  tokenCipher: createTokenCipher(resolveTokenMasterSecret(env)),
  oauthStateStore: createRedisOAuthStateStore(redis),
  reminderScheduler,
  engagementScheduler,
  outboundWebhookScheduler,
  webhookDeliverer: createWebhookDeliverer(),
  emailProvider: createEmailProvider(env, logger),
});

const server: Server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'api listening');
});

server.on('error', (err: Error) => {
  logger.fatal({ err }, 'http server error');
  process.exit(1);
});

function closeServer(httpServer: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    httpServer.close((err) => {
      if (err) reject(err);
      else resolve();
    });
    // Let in-flight requests finish but drop idle keep-alive sockets now.
    httpServer.closeIdleConnections();
  });
}

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals, log: Logger): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, 'shutdown started');

  const forceExit = setTimeout(() => {
    log.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  const failures: unknown[] = [];
  // 1. Stop accepting connections and drain in-flight requests.
  try {
    await closeServer(server);
  } catch (err: unknown) {
    failures.push(err);
  }
  // 2. Release DB pool and Redis regardless of step 1's outcome.
  const cleanup = await Promise.allSettled([
    disconnectPrisma(),
    Promise.all([
      indexingQueue.close(),
      reminderScheduler.close(),
      engagementScheduler.close(),
      outboundWebhookScheduler.close(),
    ]).then(() => closeRedis(queueConnection)),
    closeRedis(redis),
  ]);
  for (const result of cleanup) {
    if (result.status === 'rejected') failures.push(result.reason);
  }

  for (const err of failures) {
    log.error({ err }, 'error during shutdown');
  }
  log.info('shutdown complete');
  process.exit(failures.length === 0 ? 0 : 1);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void shutdown(signal, logger);
  });
}
