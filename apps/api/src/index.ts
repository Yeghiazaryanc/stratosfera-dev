import type { Server } from 'node:http';
import { disconnectPrisma, pingDatabase } from '@stratosfera/db';
import { createApp } from './app';
import { loadApiEnv } from './config/env';
import { checkDbRole, mustEnforceDbRole, queryAppDbRole } from './lib/db-role-guard';
import { API_MAX_PARSE_WAIT_MS, API_MAX_WAITING_PARSES } from './lib/file-parsing/limits';
import { createFileParser } from './lib/file-parsing/parser-process';
import { createLogger, type Logger } from './lib/logger';
import { createRedisRateLimiter } from './lib/rate-limiter';
import {
  closeRedis,
  createBullConnection,
  createRateLimitRedisClient,
  createRedisClient,
  createRedisSubscriber,
  pingRedis,
} from './lib/redis';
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
import { createCalendarSyncScheduler } from './modules/bookings/calendar-sync-queue';
import { createReminderScheduler } from './modules/bookings/reminder-queue';
import { createRedisOAuthStateStore } from './modules/calendar/oauth-state';
import { createCalendarProvider } from './modules/calendar/provider-factory';
import { createEmailProvider } from './modules/notifications/email-provider';
import { createWebhookDeliverer } from './modules/webhooks/outbound-webhook-delivery';
import { createOutboundWebhookScheduler } from './modules/webhooks/outbound-webhook-queue';
import { createAiResumeScheduler } from './modules/inbox/ai-resume-queue';
import { createRedisInboxPublisher } from './modules/inbox/inbox-events';
import { createRedisPubSubSubscriber, createSseBroker } from './modules/inbox/sse-broker';
import { createMetaInboundQueue } from './modules/meta/meta-inbound-queue';
import { createPasswordResetQueue } from './modules/auth/password-reset-queue';
import { resolveMetaWebhookSecrets } from './modules/meta/meta-signature';
import { createMetaProvider } from './modules/meta/provider-factory';
import { createBillingRuntime } from './modules/billing/factory';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const env = loadApiEnv();
const logger = createLogger({ level: env.LOG_LEVEL });

// Before any connection or listener: tenant isolation depends on this role.
const dbRoleAllowed = await checkDbRole({
  query: queryAppDbRole,
  enforce: mustEnforceDbRole(env),
  logger,
});
if (!dbRoleAllowed) process.exit(1);

const redis = createRedisClient(env.REDIS_URL, logger);
const rateLimitRedis = createRateLimitRedisClient(env.REDIS_URL, logger);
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

const calendarSyncScheduler = createCalendarSyncScheduler({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const aiResumeScheduler = createAiResumeScheduler({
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

const passwordResetQueue = createPasswordResetQueue({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const metaInboundQueue = createMetaInboundQueue({
  connection: queueConnection,
  prefix: env.BULLMQ_PREFIX,
  logger,
});

const metaProvider = createMetaProvider(env, logger);

if (env.NODE_ENV === 'production' && env.FEEDBACK_TO_EMAIL === undefined) {
  logger.warn('FEEDBACK_TO_EMAIL is not set: Feedback & Ideas go to the fallback inbox');
}

// One shared Pub/Sub subscriber per API process feeds every SSE stream.
const sseSubscriber = createRedisSubscriber(env.REDIS_URL, logger);
const sseBroker = createSseBroker({
  subscriber: createRedisPubSubSubscriber(sseSubscriber),
  logger,
});

const fileParser = createFileParser({
  logger,
  maxWaiting: API_MAX_WAITING_PARSES,
  maxWaitMs: API_MAX_PARSE_WAIT_MS,
});

const app = createApp({
  logger,
  fileParser,
  checks: {
    postgres: pingDatabase,
    redis: () => pingRedis(redis),
  },
  webOrigin: env.WEB_ORIGIN,
  accessSecret,
  secureCookies: env.NODE_ENV === 'production',
  rateLimiter: createRedisRateLimiter(rateLimitRedis),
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
  calendarSyncScheduler,
  aiResumeScheduler,
  engagementScheduler,
  outboundWebhookScheduler,
  webhookDeliverer: createWebhookDeliverer(),
  emailProvider: createEmailProvider(env, logger),
  passwordResetQueue,
  metaProvider,
  metaWebhookSecrets: resolveMetaWebhookSecrets(env),
  metaInboundQueue,
  metaEmbeddedSignup:
    metaProvider.mode === 'graph' &&
    env.META_APP_ID !== undefined &&
    env.META_WHATSAPP_EMBEDDED_CONFIG_ID !== undefined
      ? {
          appId: env.META_APP_ID,
          configId: env.META_WHATSAPP_EMBEDDED_CONFIG_ID,
          graphApiVersion: env.META_GRAPH_API_VERSION,
        }
      : null,
  inboxPublisher: createRedisInboxPublisher(redis, logger),
  sseBroker,
  billing: createBillingRuntime(env, logger),
  feedbackToEmail: env.FEEDBACK_TO_EMAIL ?? null,
  trustProxy: env.TRUST_PROXY,
  ...(env.EDGE_PROXY_SECRET !== undefined && { edgeProxySecret: env.EDGE_PROXY_SECRET }),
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
  fileParser.shutdown();

  const forceExit = setTimeout(() => {
    log.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  const failures: unknown[] = [];
  // 0. End long-lived SSE streams first, or server.close() would wait on them.
  try {
    await sseBroker.closeAll();
  } catch (err: unknown) {
    failures.push(err);
  }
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
      calendarSyncScheduler.close(),
      aiResumeScheduler.close(),
      engagementScheduler.close(),
      outboundWebhookScheduler.close(),
      metaInboundQueue.close(),
      passwordResetQueue.close(),
    ]).then(() => closeRedis(queueConnection)),
    closeRedis(redis),
    closeRedis(rateLimitRedis),
    closeRedis(sseSubscriber),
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
