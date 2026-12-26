/**
 * Background worker process: consumes the `knowledge-indexing`,
 * `booking-reminders`, `calendar-sync`, `calendar-sync-sweep`, `engagement-jobs`, `outbound-webhooks`, `meta-inbound`,
 * `ai-reply-debounce`, `ai-turn-sweep`, `ai-resume`, `weekly-win` and `password-reset`
 * BullMQ queues.
 *
 *   pnpm --filter @stratosfera/api dev:worker
 */
import { disconnectPrisma } from '@stratosfera/db';
import { createBookingDomain } from './composition';
import { loadWorkerEnv } from './config/env';
import { checkDbRole, mustEnforceDbRole, queryAppDbRole } from './lib/db-role-guard';
import { createFileParser } from './lib/file-parsing/parser-process';
import { createLogger } from './lib/logger';
import { DEFAULT_RATE_LIMITS, createRedisRateLimiter } from './lib/rate-limiter';
import { closeRedis, createBullConnection, createQueuedRedisClient } from './lib/redis';
import { createRedisMemoryMonitor } from './lib/redis-memory-monitor';
import { createObjectStorage } from './lib/storage/factory';
import { createTokenCipher, resolveTokenMasterSecret } from './lib/token-crypto';
import { attachWorkerFailureHandler } from './lib/worker-failure';
import { createMediaPreprocessor } from './modules/ai/media-preprocessor';
import {
  createEmbeddingProvider,
  createLlmProvider,
  createMediaProvider,
} from './modules/ai/provider-factory';
import { createCalendarSyncScheduler } from './modules/bookings/calendar-sync-queue';
import {
  createCalendarSyncSweepQueue,
  createCalendarSyncSweepWorker,
} from './modules/bookings/calendar-sync-sweeper';
import { createCalendarSyncWorker } from './modules/bookings/calendar-sync-worker';
import { createReminderScheduler } from './modules/bookings/reminder-queue';
import {
  createBookingReminderWorker,
  createReminderDispatcher,
} from './modules/bookings/reminder-worker';
import { createCalendarProvider } from './modules/calendar/provider-factory';
import { createAiTurnEngine } from './modules/conversation/ai-turn-engine';
import { createEngagementDispatcher } from './modules/engagement/engagement-dispatcher';
import { createEngagementScheduler } from './modules/engagement/engagement-queue';
import { createEngagementWorker } from './modules/engagement/engagement-worker';
import { createAiResumeScheduler } from './modules/inbox/ai-resume-queue';
import { createAiResumeWorker } from './modules/inbox/ai-resume-worker';
import { createRedisInboxPublisher } from './modules/inbox/inbox-events';
import { createKnowledgeIndexingWorker } from './modules/knowledge/indexing-worker';
import { createAiReplyScheduler } from './modules/meta/ai-reply-queue';
import { createAiTurnSweepQueue, createAiTurnSweepWorker } from './modules/meta/ai-turn-sweeper';
import {
  createDebouncedReplyProcessor,
  createDebouncedReplyWorker,
} from './modules/meta/debounce-worker';
import {
  createMetaInboundProcessor,
  createMetaInboundWorker,
} from './modules/meta/meta-inbound-worker';
import { createMetaOutbound } from './modules/meta/meta-outbound';
import { createMetaProvider } from './modules/meta/provider-factory';
import { createEmailProvider } from './modules/notifications/email-provider';
import { createPasswordResetWorker } from './modules/auth/password-reset-worker';
import { createPasswordResetService } from './modules/auth/password-reset.service';
import { createWebhookDeliverer } from './modules/webhooks/outbound-webhook-delivery';
import { createOutboundWebhookScheduler } from './modules/webhooks/outbound-webhook-queue';
import { createOutboundWebhookWorker } from './modules/webhooks/outbound-webhook-worker';
import { createWeeklyWinQueue } from './modules/weekly-win/weekly-win-queue';
import { createWeeklyWinWorker } from './modules/weekly-win/weekly-win-worker';

const SHUTDOWN_TIMEOUT_MS = 30_000;

const env = loadWorkerEnv();
const logger = createLogger({ level: env.LOG_LEVEL, service: 'stratosfera-worker' });

// Before any Worker exists (they start consuming on construction).
const dbRoleAllowed = await checkDbRole({
  query: queryAppDbRole,
  enforce: mustEnforceDbRole(env),
  logger,
});
if (!dbRoleAllowed) process.exit(1);

const connection = createBullConnection(env.REDIS_URL, 'worker', logger);
// Producers (AI booking → reminders / engagement / webhooks; debounce scheduling)
// and sender rate limits, which must fail fast to be able to fail open.
const producerConnection = createBullConnection(env.REDIS_URL, 'producer', logger);
// Plain commands: Inbox Pub/Sub publishing.
const redis = createQueuedRedisClient(env.REDIS_URL, logger, 'worker-commands');

const now = (): Date => new Date();
const emailProvider = createEmailProvider(env, logger);
const storage = createObjectStorage(env, logger);
const embeddingProvider = createEmbeddingProvider(env, logger);
const cipher = createTokenCipher(resolveTokenMasterSecret(env));
const metaProvider = createMetaProvider(env, logger);
const publisher = createRedisInboxPublisher(redis, logger);

const producers = {
  reminders: createReminderScheduler({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  aiResume: createAiResumeScheduler({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  weeklyWin: createWeeklyWinQueue({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  calendarSync: createCalendarSyncScheduler({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  engagement: createEngagementScheduler({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  outboundWebhooks: createOutboundWebhookScheduler({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  aiReplies: createAiReplyScheduler({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  aiTurnSweep: createAiTurnSweepQueue({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
  calendarSyncSweep: createCalendarSyncSweepQueue({
    connection: producerConnection,
    prefix: env.BULLMQ_PREFIX,
    logger,
  }),
};

const calendarProvider = createCalendarProvider(env, logger);

const bookingDomain = createBookingDomain({
  calendarProvider,
  cipher,
  reminders: producers.reminders,
  calendarSync: producers.calendarSync,
  engagement: producers.engagement,
  outboundWebhooks: producers.outboundWebhooks,
  emailProvider,
  webOrigin: env.WEB_ORIGIN,
  logger,
  now,
});

const engine = createAiTurnEngine({
  llmProvider: createLlmProvider(env, logger),
  mediaPreprocessor: createMediaPreprocessor(),
  mediaProvider: createMediaProvider(env, logger),
  storage,
  embeddingProvider,
  bookingService: bookingDomain.bookingService,
  availabilityService: bookingDomain.availabilityService,
  waitlistService: bookingDomain.waitlistService,
  engagement: producers.engagement,
  logger,
});

const metaOutbound = createMetaOutbound({
  metaProvider,
  cipher,
  publisher,
  templates: { reminder: env.META_REMINDER_TEMPLATE_NAME, review: env.META_REVIEW_TEMPLATE_NAME },
  logger,
});

const fileParser = createFileParser({ logger });

const indexing = createKnowledgeIndexingWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  storage,
  fileParser,
  embeddingProvider,
  logger,
});

const reminders = createBookingReminderWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  dispatcher: createReminderDispatcher({ logger, emailProvider, meta: metaOutbound }),
  logger,
});

const calendarSync = createCalendarSyncWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  sync: {
    calendarService: bookingDomain.calendarService,
    calendarProvider,
    calendarSync: producers.calendarSync,
    logger,
    now,
  },
  logger,
});

const calendarSyncSweep = createCalendarSyncSweepWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  sweep: { calendarSync: producers.calendarSync, logger },
  logger,
});
// Idempotent, like the weekly win tick below.
producers.calendarSyncSweep.ensureTickScheduler().catch((err: unknown) => {
  logger.error(
    { errName: err instanceof Error ? err.name : 'unknown' },
    'calendar sync sweep tick scheduler registration failed',
  );
});

const engagement = createEngagementWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  dispatcher: createEngagementDispatcher({ logger, emailProvider, meta: metaOutbound }),
  logger,
});

const webhooks = createOutboundWebhookWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  deliver: createWebhookDeliverer(),
  cipher,
  logger,
});

const metaInbound = createMetaInboundWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  processor: createMetaInboundProcessor({
    metaProvider,
    cipher,
    storage,
    aiReplies: producers.aiReplies,
    senderRateLimit: {
      limiter: createRedisRateLimiter(producerConnection),
      rule: DEFAULT_RATE_LIMITS.metaInboundSender,
    },
    engagement: producers.engagement,
    publisher,
    aiResume: producers.aiResume,
    logger,
    now,
  }),
  logger,
});

const aiReplies = createDebouncedReplyWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  processor: createDebouncedReplyProcessor({
    engine,
    calendarService: bookingDomain.calendarService,
    metaProvider,
    cipher,
    storage,
    publisher,
    aiResume: producers.aiResume,
    emailProvider,
    webOrigin: env.WEB_ORIGIN,
    logger,
    now,
  }),
  logger,
});

const aiTurnSweep = createAiTurnSweepWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  sweep: { aiReplies: producers.aiReplies, publisher, logger },
  logger,
});
// Idempotent, like the weekly win tick below.
producers.aiTurnSweep.ensureTickScheduler().catch((err: unknown) => {
  logger.error(
    { errName: err instanceof Error ? err.name : 'unknown' },
    'ai turn sweep tick scheduler registration failed',
  );
});

const aiResume = createAiResumeWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  publisher,
  logger,
});

const weeklyWin = createWeeklyWinWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  queue: producers.weeklyWin,
  send: { emailProvider, webOrigin: env.WEB_ORIGIN, logger, now },
  logger,
});
// Idempotent: re-registering the same scheduler id on every boot is a no-op update.
producers.weeklyWin.ensureTickScheduler().catch((err: unknown) => {
  logger.error(
    { errName: err instanceof Error ? err.name : 'unknown' },
    'weekly win tick scheduler registration failed',
  );
});

const passwordResets = createPasswordResetWorker({
  connection,
  prefix: env.BULLMQ_PREFIX,
  service: createPasswordResetService({ emailProvider, webOrigin: env.WEB_ORIGIN, logger, now }),
  logger,
});

const consumers = [
  indexing,
  reminders,
  calendarSync,
  calendarSyncSweep,
  engagement,
  webhooks,
  metaInbound,
  aiReplies,
  aiTurnSweep,
  aiResume,
  weeklyWin,
  passwordResets,
];

// Every consumer factory already attaches its own `error` listener.
for (const { worker } of consumers) {
  attachWorkerFailureHandler(worker, { logger });
  worker.on('ready', () => {
    logger.info({ queue: worker.name }, 'worker ready');
  });
}

const redisMemoryMonitor = createRedisMemoryMonitor({ redis, logger });
redisMemoryMonitor.start();

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutdown started');
  // The interrupted indexing job is retried after the restart.
  fileParser.shutdown();
  redisMemoryMonitor.stop();

  const forceExit = setTimeout(() => {
    logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'worker shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  const failures: unknown[] = [];
  // 1. Stop taking jobs and let active ones finish (worker.close waits for them).
  const closed = await Promise.allSettled(consumers.map((c) => c.close()));
  for (const result of closed) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  // 2. Producers, then DB pool and Redis.
  const producersClosed = await Promise.allSettled(Object.values(producers).map((p) => p.close()));
  for (const result of producersClosed) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  const cleanup = await Promise.allSettled([
    disconnectPrisma(),
    closeRedis(connection),
    closeRedis(producerConnection),
    closeRedis(redis),
  ]);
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
