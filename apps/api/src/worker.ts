/**
 * Background worker process: consumes the `knowledge-indexing`,
 * `booking-reminders`, `engagement-jobs` and `outbound-webhooks` BullMQ queues.
 *
 *   pnpm --filter @stratosfera/api dev:worker
 */
import { disconnectPrisma } from '@stratosfera/db';
import { loadWorkerEnv } from './config/env';
import { createLogger } from './lib/logger';
import { closeRedis, createBullConnection } from './lib/redis';
import { createObjectStorage } from './lib/storage/factory';
import { createEmbeddingProvider } from './modules/ai/provider-factory';
import { createTokenCipher, resolveTokenMasterSecret } from './lib/token-crypto';
import {
  createBookingReminderWorker,
  createReminderDispatcher,
} from './modules/bookings/reminder-worker';
import { createEngagementDispatcher } from './modules/engagement/engagement-dispatcher';
import { createEmailProvider } from './modules/notifications/email-provider';
import { createWebhookDeliverer } from './modules/webhooks/outbound-webhook-delivery';
import { createOutboundWebhookWorker } from './modules/webhooks/outbound-webhook-worker';
import { createEngagementWorker } from './modules/engagement/engagement-worker';
import { createKnowledgeIndexingWorker } from './modules/knowledge/indexing-worker';

const SHUTDOWN_TIMEOUT_MS = 30_000;

const env = loadWorkerEnv();
const logger = createLogger({ level: env.LOG_LEVEL, service: 'stratosfera-worker' });
const connection = createBullConnection(env.REDIS_URL, 'worker', logger);
const emailProvider = createEmailProvider(env, logger);

const indexing = createKnowledgeIndexingWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  storage: createObjectStorage(env, logger),
  embeddingProvider: createEmbeddingProvider(env, logger),
  logger,
});

const reminders = createBookingReminderWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  dispatcher: createReminderDispatcher({ logger, emailProvider }),
  logger,
});

// Email now; Phase 4 adds WhatsApp / Instagram delivery behind EngagementDispatcher.
const engagement = createEngagementWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  dispatcher: createEngagementDispatcher({ logger, emailProvider }),
  logger,
});

const webhooks = createOutboundWebhookWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  deliver: createWebhookDeliverer(),
  cipher: createTokenCipher(resolveTokenMasterSecret(env)),
  logger,
});

for (const w of [indexing.worker, reminders.worker, engagement.worker, webhooks.worker]) {
  w.on('ready', () => {
    logger.info({ queue: w.name }, 'worker ready');
  });
}

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutdown started');

  const forceExit = setTimeout(() => {
    logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'worker shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  const failures: unknown[] = [];
  // 1. Stop taking jobs and let active ones finish (worker.close waits for them).
  const closed = await Promise.allSettled([
    indexing.close(),
    reminders.close(),
    engagement.close(),
    webhooks.close(),
  ]);
  for (const result of closed) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  // 2. Release DB pool and Redis.
  const cleanup = await Promise.allSettled([disconnectPrisma(), closeRedis(connection)]);
  for (const result of cleanup) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  for (const err of failures) logger.error({ err }, 'error during worker shutdown');
  logger.info('worker shutdown complete');
  process.exit(failures.length === 0 ? 0 : 1);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void shutdown(signal);
  });
}
