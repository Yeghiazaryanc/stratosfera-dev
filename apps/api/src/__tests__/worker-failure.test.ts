import { randomUUID } from 'node:crypto';
import { BOOKING_REMINDERS_QUEUE } from '@stratosfera/shared';
import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { afterAll, describe, expect, it } from 'vitest';
import { createBookingDomain } from '../composition';
import { createLogger } from '../lib/logger';
import { closeRedis, createBullConnection } from '../lib/redis';
import {
  type FailedJob,
  WORKER_FINAL_FAILURE_ALERT,
  type WorkerFailureEvent,
  attachWorkerFailureHandler,
  describeWorkerFailure,
} from '../lib/worker-failure';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { createPasswordResetWorker } from '../modules/auth/password-reset-worker';
import { createPasswordResetService } from '../modules/auth/password-reset.service';
import { createCalendarSyncSweepWorker } from '../modules/bookings/calendar-sync-sweeper';
import { createCalendarSyncWorker } from '../modules/bookings/calendar-sync-worker';
import {
  createBookingReminderWorker,
  createReminderDispatcher,
} from '../modules/bookings/reminder-worker';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { createEngagementDispatcher } from '../modules/engagement/engagement-dispatcher';
import { createEngagementWorker } from '../modules/engagement/engagement-worker';
import { createAiResumeWorker } from '../modules/inbox/ai-resume-worker';
import { createRecordingInboxPublisher } from '../modules/inbox/inbox-events';
import { createKnowledgeIndexingWorker } from '../modules/knowledge/indexing-worker';
import { createAiTurnSweepWorker } from '../modules/meta/ai-turn-sweeper';
import { createDebouncedReplyWorker } from '../modules/meta/debounce-worker';
import { createMetaInboundWorker } from '../modules/meta/meta-inbound-worker';
import { createMetaOutbound } from '../modules/meta/meta-outbound';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import { createOutboundWebhookWorker } from '../modules/webhooks/outbound-webhook-worker';
import { createWeeklyWinWorker } from '../modules/weekly-win/weekly-win-worker';
import {
  TEST_TOKEN_CIPHER,
  createCapturingLogger,
  createFakeWebhookDeliverer,
  createRecordingEngagementScheduler,
  createRecordingReminderScheduler,
  createRecordingWebhookScheduler,
  createTestStorage,
  testFileParser,
} from './helpers/test-app';

const REDIS_URL = process.env.REDIS_URL;
if (REDIS_URL === undefined) throw new Error('REDIS_URL must be set for integration tests');

const silent = createLogger({ level: 'silent' });
const connection = createBullConnection(REDIS_URL, 'worker', silent);
const prefix = `test-wf-${randomUUID()}`;
const tenantId = randomUUID();
const now = () => new Date();

afterAll(async () => {
  const keys = await connection.keys(`${prefix}:*`);
  if (keys.length > 0) await connection.del(...keys);
  await closeRedis(connection);
});

function job(overrides: Partial<FailedJob> = {}): FailedJob {
  return {
    id: 'job-1',
    name: 'send',
    data: { tenantId, correlationId: 'corr-1' },
    attemptsMade: 1,
    opts: { attempts: 3 },
    ...overrides,
  };
}

describe('describeWorkerFailure', () => {
  const failure = new Error('timeout');

  it('separates retries from final failures', () => {
    const isFinal = (j: FailedJob | undefined, err: Error = failure) =>
      describeWorkerFailure('q', j, err).finalFailure;
    expect(isFinal(job({ attemptsMade: 2 }))).toBe(false);
    expect(isFinal(job({ attemptsMade: 3 }))).toBe(true);
    expect(isFinal(job({ opts: {} }))).toBe(true);
    expect(isFinal(job(), new UnrecoverableError('stop'))).toBe(true);
    expect(isFinal(undefined)).toBe(true);
  });

  it('omits malformed trace ids instead of logging them', () => {
    const event = describeWorkerFailure(
      'q',
      job({ data: { tenantId: 'person@example.com', correlationId: 'has spaces +37499000000' } }),
      failure,
    );
    expect(event.tenantId).toBeUndefined();
    expect(event.correlationId).toBeUndefined();
    expect(describeWorkerFailure('q', job({ data: null }), failure).tenantId).toBeUndefined();
  });

  it('removes customer data from error messages', () => {
    const message = (err: Error) => describeWorkerFailure('q', job(), err).err.message;
    const text = message(
      new Error('send to person@example.com / +374 99 000-000 failed: Bearer abc.def'),
    );
    expect(text).not.toMatch(/person|example\.com|374|abc\.def/u);
    expect(text).toContain('failed');

    const prisma = Object.assign(new Error('Argument `body`: "private customer text"'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    expect(message(prisma)).toBe('Database error P2002');
    expect(message(new SyntaxError('Unexpected token, "secret"'))).not.toContain('secret');
    expect(message(new Error('x'.repeat(5_000)))).toHaveLength(300);
  });
});

describe('attachWorkerFailureHandler (real BullMQ)', () => {
  it('warns on a retry, alerts once on the final failure, and never logs job data', async () => {
    const { logger, output } = createCapturingLogger();
    const queueName = `wf-${randomUUID()}`;
    const events: WorkerFailureEvent[] = [];
    const queue = new Queue(queueName, { connection, prefix });
    const worker = new Worker(
      queueName,
      (j: Job) => {
        if (j.name === 'permanent') throw new UnrecoverableError('Invalid job payload');
        throw new Error('upstream down');
      },
      { connection, prefix },
    );
    const done = new Promise<void>((resolve) => {
      attachWorkerFailureHandler(worker, {
        logger,
        onFinalFailure: (event) => {
          events.push(event);
          if (events.length === 2) resolve();
        },
      });
    });
    try {
      const data = {
        tenantId,
        correlationId: 'corr-e2e-1',
        phone: '+37499123456',
        text: 'sentinel private message',
      };
      await queue.add('flaky', data, { attempts: 2 });
      await queue.add('permanent', data, { attempts: 5 });
      await done;
    } finally {
      await worker.close();
      await queue.close();
    }

    const lines = output()
      .split('\n')
      .filter(Boolean)
      .map((line): unknown => JSON.parse(line));
    expect(lines).toHaveLength(3);
    const alerts = output().split(WORKER_FINAL_FAILURE_ALERT).length - 1;
    expect(alerts).toBe(2);
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 40, jobName: 'flaky', attemptsMade: 1, maxAttempts: 2 }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: 50,
        alert: WORKER_FINAL_FAILURE_ALERT,
        queue: queueName,
        jobName: 'flaky',
        attemptsMade: 2,
        maxAttempts: 2,
        finalFailure: true,
        tenantId,
        correlationId: 'corr-e2e-1',
        err: { name: 'Error', message: 'upstream down' },
      }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 50, jobName: 'permanent', attemptsMade: 1, maxAttempts: 5 }),
    );
    expect(output()).not.toMatch(/sentinel|37499123456/u);
  });
});

describe('every production worker', () => {
  it('has an error listener and accepts the shared failure handler', async () => {
    const emailProvider = new MockEmailProvider();
    const calendarProvider = new MockCalendarProvider();
    const publisher = createRecordingInboxPublisher();
    const cipher = TEST_TOKEN_CIPHER;
    const webOrigin = 'http://localhost:3000';
    const meta = createMetaOutbound({
      metaProvider: new MockMetaProvider(),
      cipher,
      publisher,
      templates: { reminder: 'r', review: 'v' },
      logger: silent,
    });
    const { calendarService } = createBookingDomain({
      calendarProvider,
      cipher,
      reminders: createRecordingReminderScheduler(),
      engagement: createRecordingEngagementScheduler(),
      outboundWebhooks: createRecordingWebhookScheduler(),
      emailProvider,
      webOrigin,
      logger: silent,
      now,
    });
    const base = { connection, prefix, logger: silent };
    const unused = () => Promise.reject(new Error('no job is enqueued in this test'));
    const consumers = [
      createKnowledgeIndexingWorker({
        ...base,
        storage: createTestStorage(),
        fileParser: testFileParser,
        embeddingProvider: new MockEmbeddingProvider(),
      }),
      createBookingReminderWorker({
        ...base,
        dispatcher: createReminderDispatcher({ logger: silent, emailProvider, meta }),
      }),
      createCalendarSyncWorker({
        ...base,
        sync: { calendarService, calendarProvider, logger: silent, now },
      }),
      createCalendarSyncSweepWorker({
        ...base,
        sweep: { calendarSync: { enqueue: unused }, logger: silent },
      }),
      createEngagementWorker({
        ...base,
        dispatcher: createEngagementDispatcher({ logger: silent, emailProvider, meta }),
      }),
      createOutboundWebhookWorker({
        ...base,
        deliver: createFakeWebhookDeliverer().deliver,
        cipher,
      }),
      createMetaInboundWorker({ ...base, processor: { process: unused } }),
      createDebouncedReplyWorker({ ...base, processor: { process: unused } }),
      createAiTurnSweepWorker({
        ...base,
        sweep: { aiReplies: { schedule: unused }, publisher, logger: silent },
      }),
      createAiResumeWorker({ ...base, publisher }),
      createWeeklyWinWorker({
        ...base,
        queue: { enqueueSend: unused },
        send: { emailProvider, webOrigin, logger: silent, now },
      }),
      createPasswordResetWorker({
        ...base,
        service: createPasswordResetService({ emailProvider, webOrigin, logger: silent, now }),
      }),
    ];
    try {
      expect(new Set(consumers.map((c) => c.worker.name)).size).toBe(12);
      for (const { worker } of consumers) {
        expect(worker.listenerCount('error')).toBeGreaterThan(0);
        // Reminders settle an open claim after the final failure; nobody else may listen.
        const own = worker.name === BOOKING_REMINDERS_QUEUE ? 1 : 0;
        expect(worker.listenerCount('failed')).toBe(own);
        attachWorkerFailureHandler(worker, { logger: silent });
        expect(worker.listenerCount('failed')).toBe(own + 1);
      }
    } finally {
      await Promise.all(consumers.map((c) => c.close()));
    }
  });
});
