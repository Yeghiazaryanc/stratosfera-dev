import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { withTenantContext } from '@stratosfera/db';
import {
  type BookingActionTelemetry,
  type DebounceJobPayload,
  InboxConversationSchema,
  InboxMessagePageSchema,
  type MetaChannelType,
  type MetaInboundJobPayload,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createBookingDomain } from '../composition';
import { type KeyedGate, createKeyedGate } from '../lib/keyed-gate';
import { createRedisRateLimiter, type RateLimiter } from '../lib/rate-limiter';
import { closeRedis, createBullConnection } from '../lib/redis';
import type { ObjectStorage } from '../lib/storage/object-storage';
import { createMediaPreprocessor } from '../modules/ai/media-preprocessor';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { MockMediaProvider } from '../modules/ai/mock-media-provider';
import { MockLlmProvider } from '../modules/ai/mock-provider';
import { getMonthlyUsage } from '../modules/billing/quota.service';
import type { BookingToolset } from '../modules/bookings/booking-tools';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import {
  type AiTurnEngine,
  createAiTurnEngine,
  loadTurnContext,
} from '../modules/conversation/ai-turn-engine';
import { createRecordingInboxPublisher } from '../modules/inbox/inbox-events';
import { createAiReplyScheduler } from '../modules/meta/ai-reply-queue';
import {
  AI_TURN_MAX_SWEEPS,
  ALERT_LOST_NOTE,
  TURN_ABANDONED_ALERT,
  UNCONFIRMED_BOOKING_NOTE,
  processAiTurnSweep,
} from '../modules/meta/ai-turn-sweeper';
import {
  AMBIGUOUS_SEND_ALERT,
  type DebouncedReplyOutcome,
  MAX_FLUSHES_PER_RUN,
  createDebouncedReplyProcessor,
  createDebouncedReplyWorker,
} from '../modules/meta/debounce-worker';
import { createMetaInboundProcessor } from '../modules/meta/meta-inbound-worker';
import { MetaProviderError } from '../modules/meta/meta-provider';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createCapturingLogger,
  createMemoryRateLimiter,
  createRecordingEngagementScheduler,
  createRecordingReminderScheduler,
  createRecordingWebhookScheduler,
  createTestStorage,
} from './helpers/test-app';

const REDIS_URL = z.string().parse(process.env.REDIS_URL);
const WEB_ORIGIN = 'http://localhost:3000';
const now = () => new Date();
const { logger, output } = createCapturingLogger();

const meta = new MockMetaProvider({ instance: `rel-${randomUUID().slice(0, 6)}` });
const mail = new MockEmailProvider();
const publisher = createRecordingInboxPublisher();
const engagement = createRecordingEngagementScheduler();
const storage: ObjectStorage = createTestStorage();
const app = buildTestApp({
  metaProvider: meta,
  inboxPublisher: publisher,
  engagementScheduler: engagement,
  objectStorage: storage,
  emailProvider: mail,
});
const fixtures = new TestFixtures();

const domain = createBookingDomain({
  calendarProvider: new MockCalendarProvider(),
  cipher: TEST_TOKEN_CIPHER,
  reminders: createRecordingReminderScheduler(),
  engagement,
  outboundWebhooks: createRecordingWebhookScheduler(),
  emailProvider: mail,
  webOrigin: WEB_ORIGIN,
  logger,
  now,
});
const llm = new MockLlmProvider();
const engine = createAiTurnEngine({
  llmProvider: llm,
  mediaPreprocessor: createMediaPreprocessor(),
  mediaProvider: new MockMediaProvider(),
  storage,
  embeddingProvider: new MockEmbeddingProvider(),
  bookingService: domain.bookingService,
  availabilityService: domain.availabilityService,
  waitlistService: domain.waitlistService,
  engagement,
  logger,
});

const scheduled: DebounceJobPayload[] = [];
const recordingScheduler = {
  schedule(payload: DebounceJobPayload) {
    scheduled.push(payload);
    return Promise.resolve();
  },
};

function inboundWith(
  overrides: { limiter?: RateLimiter; schedule?: typeof recordingScheduler } = {},
) {
  return createMetaInboundProcessor({
    metaProvider: meta,
    cipher: TEST_TOKEN_CIPHER,
    storage,
    aiReplies: overrides.schedule ?? recordingScheduler,
    senderRateLimit: {
      limiter: overrides.limiter ?? createMemoryRateLimiter(),
      rule: { limit: 20, windowSec: 600 },
    },
    engagement,
    publisher,
    logger,
    now,
  });
}

function repliesWith(overrides: { engine?: AiTurnEngine; mediaGate?: KeyedGate } = {}) {
  return createDebouncedReplyProcessor({
    ...(overrides.mediaGate !== undefined && { mediaGate: overrides.mediaGate }),
    engine: overrides.engine ?? engine,
    calendarService: domain.calendarService,
    metaProvider: meta,
    cipher: TEST_TOKEN_CIPHER,
    storage,
    publisher,
    emailProvider: mail,
    webOrigin: WEB_ORIGIN,
    logger,
    now,
  });
}
const inbound = inboundWith();
const replies = repliesWith();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;
let tenantId: string;
let accountId: string;
let customerSeq = 0;

/** Only Instagram echoes our own API sends, so only there an echo can prove a delivery. */
const instagram = { accountId: '', customers: new Set<string>() };

/** Every test talks as its own customer, so conversations never interfere. */
function newCustomer(channelType: MetaChannelType = 'WHATSAPP'): string {
  customerSeq += 1;
  const customer = `37477${String(customerSeq).padStart(6, '0')}`;
  if (channelType === 'INSTAGRAM') instagram.customers.add(customer);
  return customer;
}

function channelOf(customer: string): { channelType: MetaChannelType; accountId: string } {
  return instagram.customers.has(customer)
    ? { channelType: 'INSTAGRAM', accountId: instagram.accountId }
    : { channelType: 'WHATSAPP', accountId };
}

function customerEvent(from: string, text: string): MetaInboundJobPayload {
  return {
    correlationId: `c-${randomUUID()}`,
    event: {
      kind: 'customer_message',
      ...channelOf(from),
      externalMessageId: `wamid.${randomUUID()}`,
      timestamp: new Date().toISOString(),
      from,
      profileName: null,
      contentType: 'TEXT',
      text,
      media: null,
    },
  };
}

function echoEvent(to: string, text: string): MetaInboundJobPayload {
  return {
    correlationId: `c-${randomUUID()}`,
    event: {
      kind: 'echo',
      ...channelOf(to),
      externalMessageId: `wamid.echo-${randomUUID()}`,
      timestamp: new Date().toISOString(),
      recipientId: to,
      contentType: 'TEXT',
      text,
    },
  };
}

/** Customer message through the real inbound processor; returns its scheduled AI job. */
async function say(from: string, text: string): Promise<DebounceJobPayload> {
  await inbound.process(customerEvent(from, text));
  const job = scheduled.pop();
  if (job === undefined) throw new Error('expected a scheduled AI turn');
  return job;
}

const inTenant = <T>(fn: Parameters<typeof withTenantContext<T>>[1]) =>
  withTenantContext(tenantId, fn);

function conversation(id: string) {
  return inTenant((tx) => tx.conversation.findUniqueOrThrow({ where: { id } }));
}

function turnOf(job: DebounceJobPayload) {
  const { conversationId, generation } = job;
  return inTenant((tx) =>
    tx.aiReplyTurn.findUnique({
      where: { conversationId_generation: { conversationId, generation } },
    }),
  );
}

function aiMessages(conversationId: string) {
  return inTenant((tx) =>
    tx.message.findMany({
      where: { conversationId, senderType: 'AI' },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

const sendsTo = (customer: string) =>
  meta.sentMessages.filter((m) => m.recipientId === customer).length;

const alertsFor = (alert: string, conversationId: string) =>
  output()
    .split('\n')
    .filter((line) => line.includes(`"alert":"${alert}"`) && line.includes(conversationId));

const messageEvents = (conversationId: string) =>
  publisher.events.filter(
    (e) => e.type === 'message.created' && e.conversationId === conversationId,
  ).length;

const rateLimited = () =>
  new MetaProviderError('rate_limited', 'Meta Graph send failed', { httpStatus: 429 });

function makeDue(conversationId: string, sweeps = 0) {
  return inTenant((tx) =>
    tx.conversation.update({
      where: { id: conversationId },
      data: { aiPendingDueAt: new Date(Date.now() - 1_000), aiPendingSweeps: sweeps },
    }),
  );
}

function expireLease(conversationId: string) {
  return inTenant((tx) =>
    tx.conversation.update({
      where: { id: conversationId },
      data: { aiLeaseExpiresAt: new Date(Date.now() - 1_000) },
    }),
  );
}

/** State left behind by a worker that died between the send and its record. */
function markSendAttempted({ conversationId, generation }: DebounceJobPayload) {
  return inTenant((tx) =>
    tx.aiReplyTurn.update({
      where: { conversationId_generation: { conversationId, generation } },
      data: { status: 'SEND_ATTEMPTED', sendAttemptedAt: new Date() },
    }),
  );
}

function createGate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** Holds the next LLM call open until `release`; `started` resolves once it is running. */
function holdLlm() {
  const generate = llm.generateReply.bind(llm);
  const started = createGate();
  const gate = createGate();
  vi.spyOn(llm, 'generateReply').mockImplementationOnce(async (input, signal) => {
    started.open();
    await gate.opened;
    return generate(input, signal);
  });
  return { started: started.opened, release: gate.open };
}

const nothing = (): Promise<unknown> => Promise.resolve();

/** Engine whose toolset has one writing tool; the next LLM call uses it once. */
function engineWithBookingTool(afterTool = nothing, beforeTool = nothing) {
  let executed = 0;
  const booked = (): BookingToolset => {
    let last: BookingActionTelemetry | undefined;
    return {
      definitions: [{ name: 'book_appointment', description: 'book', parameters: {} }],
      execute() {
        executed += 1;
        last = { action: 'booked', bookingId: randomUUID() };
        return Promise.resolve({ ok: true, data: {} });
      },
      lastAction: () => last,
    };
  };
  const generate = llm.generateReply.bind(llm);
  vi.spyOn(llm, 'generateReply').mockImplementationOnce(async (input, signal) => {
    await beforeTool();
    await input.tools?.execute('book_appointment', {});
    await afterTool();
    return generate(input, signal);
  });
  return {
    engine: { ...engine, bookingToolset: booked } satisfies AiTurnEngine,
    executions: () => executed,
  };
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'reliability');
  tenantId = owner.me.tenant.id;
  const connected = await owner.agent
    .post('/api/v1/channels/meta/whatsapp/connect')
    .send({ method: 'mock', coexistence: true })
    .expect(200);
  const account = z.object({ externalAccountId: z.string() });
  accountId = account.parse(connected.body).externalAccountId;
  const direct = await owner.agent
    .post('/api/v1/channels/meta/instagram/connect')
    .send({ method: 'mock' })
    .expect(200);
  instagram.accountId = account.parse(direct.body).externalAccountId;
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(() => {
  scheduled.length = 0;
  meta.failNextSendWith = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P0-1: generations survive Redis', () => {
  it('answers a returning customer with the old job retained and after Redis lost everything', async () => {
    const prefix = `test-rel-${randomUUID()}`;
    const connection = createBullConnection(REDIS_URL, 'worker', logger);
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const scheduler = createAiReplyScheduler({ connection: producer, prefix, logger });
    const worker = createDebouncedReplyWorker({
      connection,
      prefix,
      processor: replies,
      logger,
    });
    const real = inboundWith({
      schedule: { schedule: (payload) => scheduler.schedule(payload, 0) },
    });
    const customer = newCustomer();
    const answered = (count: number) =>
      vi.waitFor(
        () => {
          expect(sendsTo(customer)).toBe(count);
        },
        { timeout: 10_000, interval: 50 },
      );
    try {
      await real.process(customerEvent(customer, 'Hello'));
      await answered(1);
      // The finished job is still retained under its id.
      await real.process(customerEvent(customer, 'Hello again'));
      await answered(2);
      await worker.worker.pause();
      const keys = await producer.keys(`${prefix}:*`);
      expect(keys.length).toBeGreaterThan(0);
      await producer.del(...keys);
      await worker.worker.resume();
      await real.process(customerEvent(customer, 'And once more'));
      await answered(3);
    } finally {
      await worker.close();
      await scheduler.close();
      const keys = await producer.keys(`${prefix}:*`);
      if (keys.length > 0) await producer.del(...keys);
      await closeRedis(connection);
      await closeRedis(producer);
    }
  });

  it('gives concurrent messages unique generations and answers them once', async () => {
    const customer = newCustomer();
    const first = await say(customer, 'one');
    await Promise.all(
      ['two', 'three', 'four', 'five'].map((text) =>
        inbound.process(customerEvent(customer, text)),
      ),
    );
    const jobs = [first, ...scheduled.splice(0)];
    const generations = jobs.map((j) => j.generation).sort((a, b) => a - b);
    expect(new Set(generations).size).toBe(5);
    const outcomes = await Promise.all(jobs.map((job) => replies.process(job)));
    expect(outcomes.filter((o) => o.status === 'sent')).toEqual([
      expect.objectContaining({ batched: 5 }),
    ]);
    expect(sendsTo(customer)).toBe(1);
    expect(await conversation(first.conversationId)).toMatchObject({
      aiAnsweredGeneration: generations.at(-1),
      aiPendingGeneration: null,
      aiLeaseToken: null,
    });
  });
});

describe('P1-3: lost jobs are recovered by the sweeper', () => {
  const sweep = (conversationId: string) =>
    processAiTurnSweep({
      aiReplies: recordingScheduler,
      publisher,
      logger,
      listDue: () => Promise.resolve([{ tenantId, conversationId }]),
    });

  it('stores the turn when enqueueing fails, then re-enqueues and answers it once', async () => {
    const customer = newCustomer();
    const broken = inboundWith({
      schedule: { schedule: () => Promise.reject(new Error('redis down')) },
    });
    const stored = await broken.process(customerEvent(customer, 'Hello'));
    if (stored.status !== 'stored') throw new Error('expected a stored message');
    expect(stored.aiScheduled).toBe(false);
    const { conversationId } = stored;
    expect(scheduled).toHaveLength(0);

    await makeDue(conversationId);
    // Production discovery (SECURITY DEFINER function), two sweepers at once.
    const deps = { aiReplies: recordingScheduler, publisher, logger };
    await Promise.all([processAiTurnSweep(deps), processAiTurnSweep(deps)]);
    const jobs = scheduled.filter((j) => j.conversationId === conversationId);
    expect(jobs).toHaveLength(1);
    const after = await conversation(conversationId);
    expect(after.aiPendingSweeps).toBe(1);
    const waitMs = (after.aiPendingDueAt?.getTime() ?? 0) - Date.now();
    expect(waitMs).toBeGreaterThan(50_000);
    expect(waitMs).toBeLessThan(61_000);

    const [job] = jobs;
    if (job === undefined) throw new Error('expected a job');
    expect((await replies.process(job)).status).toBe('sent');
    expect(sendsTo(customer)).toBe(1);
    expect((await conversation(conversationId)).aiPendingGeneration).toBeNull();
  });

  it('leaves leased turns alone and resets the sweep counter on a new message', async () => {
    const customer = newCustomer();
    const { conversationId } = await say(customer, 'Hello');
    await inTenant((tx) =>
      tx.conversation.update({
        where: { id: conversationId },
        data: {
          aiPendingDueAt: new Date(0),
          aiPendingSweeps: 4,
          aiLeaseToken: randomUUID(),
          aiLeaseExpiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    expect(await sweep(conversationId)).toMatchObject({ enqueued: 0, abandoned: 0, failed: 0 });
    await say(customer, 'Still there?');
    expect((await conversation(conversationId)).aiPendingSweeps).toBe(0);
  });

  it('gives up after the last sweep: alert, staff note, no draft, nothing pending', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    meta.failNextSendWith = rateLimited();
    await expect(replies.process(job)).rejects.toBeInstanceOf(MetaProviderError);
    await makeDue(job.conversationId, AI_TURN_MAX_SWEEPS);
    expect(await sweep(job.conversationId)).toMatchObject({ abandoned: 1, enqueued: 0 });
    expect(alertsFor(TURN_ABANDONED_ALERT, job.conversationId)).toHaveLength(1);
    expect(await aiMessages(job.conversationId)).toHaveLength(0);
    const notes = await inTenant((tx) =>
      tx.message.count({ where: { conversationId: job.conversationId, senderType: 'SYSTEM' } }),
    );
    expect(notes).toBe(1);
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBeNull();
    expect((await replies.process(job)).status).toBe('already_settled');
    expect(sendsTo(customer)).toBe(0);
  });

  it('giving up on a crashed send reports it as ambiguous, without a "not generated" note', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    meta.failNextSendWith = rateLimited();
    await expect(replies.process(job)).rejects.toBeInstanceOf(MetaProviderError);
    await markSendAttempted(job);
    await makeDue(job.conversationId, AI_TURN_MAX_SWEEPS);
    expect(await sweep(job.conversationId)).toMatchObject({ abandoned: 1 });
    expect((await turnOf(job))?.status).toBe('AMBIGUOUS');
    expect(alertsFor(AMBIGUOUS_SEND_ALERT, job.conversationId)).toHaveLength(1);
    const notes = await inTenant((tx) =>
      tx.message.count({ where: { conversationId: job.conversationId, senderType: 'SYSTEM' } }),
    );
    expect(notes).toBe(0);
    expect((await aiMessages(job.conversationId))[0]?.deliveryStatus).toBe('FAILED');
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBeNull();
    expect(await replies.process(job)).toEqual({ status: 'already_settled' });
    expect(sendsTo(customer)).toBe(0);
  });

  it('giving up on an owed manager alert tells staff in the thread, even if the reply was sent', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'I want to talk to a manager');
    mail.failNext(1);
    await expect(replies.process(job)).rejects.toThrow(/alert/u);
    expect(await turnOf(job)).toMatchObject({ status: 'SENT', managerAlertSentAt: null });
    await makeDue(job.conversationId, AI_TURN_MAX_SWEEPS);
    expect(await sweep(job.conversationId)).toMatchObject({ abandoned: 1, enqueued: 0 });
    const notes = await inTenant((tx) =>
      tx.message.findMany({
        where: { conversationId: job.conversationId, senderType: 'SYSTEM' },
        select: { body: true },
      }),
    );
    expect(notes).toEqual([{ body: ALERT_LOST_NOTE }]);
    const alerts = alertsFor(TURN_ABANDONED_ALERT, job.conversationId);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('"alertLost":true');
    expect(await conversation(job.conversationId)).toMatchObject({
      mode: 'HUMAN',
      aiPendingGeneration: null,
    });
    expect(sendsTo(customer)).toBe(1);
  });
});

describe('Sender rate limit', () => {
  it('never counts messages of a conversation a human handles', async () => {
    const customer = newCustomer();
    const memory = createMemoryRateLimiter();
    const hit = vi.fn(memory.hit.bind(memory));
    const limited = inboundWith({ limiter: { hit } });
    await limited.process(customerEvent(customer, 'Hello'));
    expect(hit).toHaveBeenCalledTimes(1);
    const job = scheduled.pop();
    if (job === undefined) throw new Error('expected a job');
    await owner.agent
      .patch(`/api/v1/inbox/conversations/${job.conversationId}/mode`)
      .send({ mode: 'HUMAN' })
      .expect(200);
    for (let i = 0; i < 25; i += 1) {
      expect((await limited.process(customerEvent(customer, `msg ${String(i)}`))).status).toBe(
        'stored',
      );
    }
    expect(hit).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveLength(0);
  });

  it('fails open when Redis refuses connections', async () => {
    const client = createBullConnection('redis://127.0.0.1:1', 'producer', logger);
    try {
      const open = inboundWith({ limiter: createRedisRateLimiter(client) });
      expect(await open.process(customerEvent(newCustomer(), 'Hello'))).toMatchObject({
        status: 'stored',
        aiScheduled: true,
      });
    } finally {
      client.disconnect();
    }
  });

  it('fails open within the command timeout when Redis accepts but stops answering', async () => {
    // A proxy to the real Redis that swallows everything once `stalled`.
    const target = new URL(REDIS_URL);
    let stalled = false;
    const server = createServer((socket) => {
      const upstream = connect(Number(target.port || '6379'), target.hostname);
      const close = () => {
        socket.destroy();
        upstream.destroy();
      };
      for (const side of [socket, upstream]) side.on('error', close).on('close', close);
      socket.on('data', (chunk) => {
        if (!stalled) upstream.write(chunk);
      });
      upstream.on('data', (chunk) => socket.write(chunk));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('expected a TCP port');
    const client = createBullConnection(
      `redis://127.0.0.1:${String(address.port)}`,
      'producer',
      logger,
    );
    try {
      await vi.waitFor(
        () => {
          expect(client.status).toBe('ready');
        },
        { timeout: 5_000 },
      );
      stalled = true;
      const open = inboundWith({ limiter: createRedisRateLimiter(client) });
      const startedAt = Date.now();
      expect(await open.process(customerEvent(newCustomer(), 'Hello'))).toMatchObject({
        status: 'stored',
        aiScheduled: true,
      });
      expect(Date.now() - startedAt).toBeLessThan(8_000);
    } finally {
      client.disconnect();
      server.close();
    }
  });
});

describe('P1-4: escalations', () => {
  const ASK = 'I want to talk to a manager';

  it('alerts managers once and delivers the reply on the retry', async () => {
    const customer = newCustomer();
    const job = await say(customer, ASK);
    const mails = mail.deliveries.length;
    meta.failNextSendWith = rateLimited();
    await expect(replies.process(job)).rejects.toBeInstanceOf(MetaProviderError);
    expect(mail.deliveries.length - mails).toBe(1);
    expect(await conversation(job.conversationId)).toMatchObject({
      mode: 'HUMAN',
      aiPendingGeneration: job.generation,
    });
    expect(await replies.process(job)).toMatchObject({
      status: 'sent',
      handoff: true,
      resumed: true,
    });
    expect(mail.deliveries.length - mails).toBe(1);
    expect(sendsTo(customer)).toBe(1);
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBeNull();
  });

  it('still answers the customer when the alert fails, and retries only the alert', async () => {
    const customer = newCustomer();
    const job = await say(customer, ASK);
    const mails = mail.deliveries.length;
    mail.failNext(1);
    await expect(replies.process(job)).rejects.toThrow(/alert/u);
    expect(sendsTo(customer)).toBe(1);
    expect(mail.deliveries.length).toBe(mails);
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBe(job.generation);
    expect(await replies.process(job)).toEqual({ status: 'alert_sent' });
    expect(mail.deliveries.length - mails).toBe(1);
    expect(sendsTo(customer)).toBe(1);
    expect(await replies.process(job)).toEqual({ status: 'already_sent' });
  });

  it('a newer message is not a takeover: a rejected reply and a failed alert are both retried', async () => {
    const customer = newCustomer();
    const job = await say(customer, ASK);
    const held = holdLlm();
    const mails = mail.deliveries.length;
    mail.failNext(1);
    const newer: { job?: DebounceJobPayload } = {};
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async () => {
      if (newer.job === undefined) throw new Error('expected a newer turn');
      // Mode is HUMAN by now, so the newer job settles its own turn mid-send.
      expect(await replies.process(newer.job)).toEqual({ status: 'skipped_human' });
      throw rateLimited();
    });
    const running = replies.process(job);
    await held.started;
    newer.job = await say(customer, 'hello?');
    held.release();
    await expect(running).rejects.toBeInstanceOf(MetaProviderError);
    expect((await turnOf(job))?.status).toBe('READY');
    expect(await aiMessages(job.conversationId)).toHaveLength(1);
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBe(job.generation);
    expect(mail.deliveries.length).toBe(mails);

    expect(await replies.process(job)).toMatchObject({ status: 'sent', handoff: true });
    expect(mail.deliveries.length - mails).toBe(1);
    expect(sendsTo(customer)).toBe(1);
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBeNull();
  });

  it('drops the unsent escalation reply once an agent answered', async () => {
    const customer = newCustomer();
    const job = await say(customer, ASK);
    meta.failNextSendWith = rateLimited();
    await expect(replies.process(job)).rejects.toBeInstanceOf(MetaProviderError);
    await owner.agent
      .post(`/api/v1/inbox/conversations/${job.conversationId}/messages`)
      .send({ body: 'Hi, this is Anna' })
      .expect(201);
    expect(await replies.process(job)).toEqual({ status: 'already_settled' });
    expect(await aiMessages(job.conversationId)).toHaveLength(0);
    expect(sendsTo(customer)).toBe(1); // the agent's
  });
});

describe('P1-5: one owner per conversation', () => {
  it('overlapping jobs produce one booking and one reply', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Book me in');
    const gate = createGate();
    const booking = engineWithBookingTool(() => gate.opened);
    const processor = repliesWith({ engine: booking.engine });
    const running = processor.process(job);
    await vi.waitFor(() => {
      expect(booking.executions()).toBe(1);
    });
    expect(await processor.process(job)).toEqual({ status: 'busy' });
    gate.open();
    expect((await running).status).toBe('sent');
    expect(booking.executions()).toBe(1);
    expect(sendsTo(customer)).toBe(1);
  });

  it('a busy job is delayed without using an attempt, and gives up after the cap', async () => {
    const prefix = `test-busy-${randomUUID()}`;
    const connection = createBullConnection(REDIS_URL, 'worker', logger);
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const scheduler = createAiReplyScheduler({ connection: producer, prefix, logger });
    const queue = new Queue('ai-reply-debounce', { connection: producer, prefix });
    const run = async (busyTimes: number) => {
      let calls = 0;
      const worker = createDebouncedReplyWorker({
        connection,
        prefix,
        logger,
        busyRetryDelayMs: 1,
        processor: {
          process(): Promise<DebouncedReplyOutcome> {
            calls += 1;
            return Promise.resolve({ status: calls <= busyTimes ? 'busy' : 'empty' });
          },
        },
      });
      const done = new Promise<{ attemptsMade: number; outcome: DebouncedReplyOutcome }>(
        (resolve) => {
          worker.worker.once('completed', (finished, outcome) => {
            resolve({ attemptsMade: finished.attemptsMade, outcome });
          });
        },
      );
      const payload = {
        tenantId,
        conversationId: randomUUID(),
        generation: 1001,
        correlationId: 'c-busy',
      };
      await scheduler.schedule(payload, 0);
      const result = await done;
      await worker.close();
      return { ...result, calls };
    };
    try {
      const recovered = await run(3);
      expect(recovered).toMatchObject({ calls: 4, outcome: { status: 'empty' } });
      const stuck = await run(1_000);
      expect(stuck).toMatchObject({ calls: 41, outcome: { status: 'busy' } });
      // Same count as a job that succeeded at once: delays are free.
      expect(stuck.attemptsMade).toBe(recovered.attemptsMade);
      expect(await queue.getFailedCount()).toBe(0);
    } finally {
      await queue.close();
      await scheduler.close();
      const keys = await producer.keys(`${prefix}:*`);
      if (keys.length > 0) await producer.del(...keys);
      await closeRedis(connection);
      await closeRedis(producer);
    }
  });

  it('an expired lease is taken over and the stale worker cannot send', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    const held = holdLlm();
    const stale = replies.process(job);
    await held.started;
    await expireLease(job.conversationId);
    expect((await replies.process(job)).status).toBe('sent');
    held.release();
    expect(await stale).toEqual({ status: 'lease_lost' });
    expect(sendsTo(customer)).toBe(1);
    expect(await aiMessages(job.conversationId)).toHaveLength(1);
  });

  it('a takeover during generation stops the booking tool and the reply', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Book me in');
    // The takeover lands before the model calls its tool.
    const booking = engineWithBookingTool(nothing, async () => {
      await owner.agent
        .patch(`/api/v1/inbox/conversations/${job.conversationId}/mode`)
        .send({ mode: 'HUMAN' })
        .expect(200);
    });
    expect(await repliesWith({ engine: booking.engine }).process(job)).toEqual({
      status: 'skipped_human',
    });
    expect(booking.executions()).toBe(0);
    expect(sendsTo(customer)).toBe(0);
    expect(await aiMessages(job.conversationId)).toHaveLength(0);
  });

  it('commits HUMAN before an agent reply is sent and keeps it when the send fails', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    let modeDuringSend: string | undefined;
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async () => {
      modeDuringSend = (await conversation(job.conversationId)).mode;
      throw rateLimited();
    });
    await owner.agent
      .post(`/api/v1/inbox/conversations/${job.conversationId}/messages`)
      .send({ body: 'Hi there' })
      .expect(503);
    expect(modeDuringSend).toBe('HUMAN');
    expect((await conversation(job.conversationId)).mode).toBe('HUMAN');
    expect((await replies.process(job)).status).toBe('superseded');
    expect(sendsTo(customer)).toBe(0);
  });
});

describe('A newer message during a turn', () => {
  it('supersedes a plain reply; the next turn answers both messages', async () => {
    const customer = newCustomer();
    const first = await say(customer, 'Hello');
    const held = holdLlm();
    const running = replies.process(first);
    await held.started;
    const second = await say(customer, 'and what are your prices?');
    held.release();
    expect(await running).toEqual({ status: 'superseded' });
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 2 });
    expect(sendsTo(customer)).toBe(1);
  });

  it('does not suppress a booking confirmation; then answers the new message', async () => {
    const customer = newCustomer();
    const first = await say(customer, 'Book me in');
    let second: DebounceJobPayload | undefined;
    const booking = engineWithBookingTool(async () => {
      second = await say(customer, 'is there parking?');
    });
    expect((await repliesWith({ engine: booking.engine }).process(first)).status).toBe('sent');
    expect((await turnOf(first))?.kind).toBe('booking');
    if (second === undefined) throw new Error('expected a second turn');
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 1 });
    expect(sendsTo(customer)).toBe(2);
  });
});

describe('An unsent booking confirmation goes out before the next answer', () => {
  /** G1 booked, but Meta rejected its confirmation; then the customer wrote G2. */
  async function unsentConfirmation() {
    const customer = newCustomer();
    const first = await say(customer, 'Book me in');
    const booking = engineWithBookingTool();
    meta.failNextSendWith = rateLimited();
    await expect(repliesWith({ engine: booking.engine }).process(first)).rejects.toBeInstanceOf(
      MetaProviderError,
    );
    const [confirmation] = await aiMessages(first.conversationId);
    if (confirmation === undefined) throw new Error('expected a stored confirmation');
    const second = await say(customer, 'is there parking?');
    return { customer, first, second, confirmation, booking };
  }

  it('READY: sends it first, then answers only the new message with it in the history', async () => {
    const { customer, first, second, confirmation, booking } = await unsentConfirmation();
    const generate = vi.spyOn(llm, 'generateReply');
    generate.mockClear();
    let answeredAtLlm: number | undefined;
    const original = MockLlmProvider.prototype.generateReply.bind(llm);
    generate.mockImplementationOnce(async (input, signal) => {
      const state = await conversation(first.conversationId);
      answeredAtLlm = state.aiAnsweredGeneration;
      expect(state.aiLeaseExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 100_000);
      expect(sendsTo(customer)).toBe(1);
      expect(JSON.stringify(input)).toContain(JSON.stringify(confirmation.body));
      return original(input, signal);
    });
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 1 });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(answeredAtLlm).toBe(first.generation);
    const sent = meta.sentMessages.filter((m) => m.recipientId === customer);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ text: confirmation.body });
    expect((await turnOf(first))?.status).toBe('SENT');
    expect(booking.executions()).toBe(1);
    expect(await replies.process(first)).toEqual({ status: 'already_sent' });
    expect(await conversation(first.conversationId)).toMatchObject({
      aiAnsweredGeneration: second.generation,
      aiPendingGeneration: null,
      aiLeaseToken: null,
    });
  });

  it('stale SEND_ATTEMPTED: ambiguous with one alert, never resent, new message answered', async () => {
    const { customer, first, second } = await unsentConfirmation();
    await markSendAttempted(first);
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 1 });
    expect((await turnOf(first))?.status).toBe('AMBIGUOUS');
    expect(alertsFor(AMBIGUOUS_SEND_ALERT, first.conversationId)).toHaveLength(1);
    expect(sendsTo(customer)).toBe(1);
  });

  it('permanently rejected: marked failed, new message still answered', async () => {
    const { customer, first, second } = await unsentConfirmation();
    meta.failNextSendWith = new MetaProviderError('invalid_request', 'x', { httpStatus: 400 });
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 1 });
    expect((await turnOf(first))?.status).toBe('FAILED');
    expect(sendsTo(customer)).toBe(1);
  });

  it.each([
    ['429', rateLimited()],
    ['structured 5xx', new MetaProviderError('http', 'x', { httpStatus: 503, notAccepted: true })],
  ])('%s again: the new message waits, and the retry sends both in order', async (_l, failure) => {
    const { customer, first, second, confirmation } = await unsentConfirmation();
    meta.failNextSendWith = failure;
    await expect(replies.process(second)).rejects.toBe(failure);
    expect((await turnOf(first))?.status).toBe('READY');
    expect(await turnOf(second)).toBeNull();
    expect(sendsTo(customer)).toBe(0);
    expect(await conversation(first.conversationId)).toMatchObject({
      aiPendingGeneration: second.generation,
      aiLeaseToken: null,
    });
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 1 });
    const sent = meta.sentMessages.filter((m) => m.recipientId === customer);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ text: confirmation.body });
  });

  it('delivery proven only by the echo: the next turn does not replay the booking request', async () => {
    const customer = newCustomer('INSTAGRAM');
    const first = await say(customer, 'Book me in');
    const booking = engineWithBookingTool();
    const taken = await inTenant((tx) =>
      tx.message.findFirstOrThrow({
        where: { externalMessageId: { not: null } },
        select: { externalMessageId: true },
      }),
    );
    // Sent, but the "record" TX fails on the unique external id.
    vi.spyOn(meta, 'sendTextMessage').mockResolvedValueOnce({
      externalMessageId: taken.externalMessageId ?? '',
    });
    await expect(repliesWith({ engine: booking.engine }).process(first)).rejects.toThrow();
    const [confirmation] = await aiMessages(first.conversationId);
    const echo = echoEvent(customer, confirmation?.body ?? '');
    expect(await inbound.process(echo)).toEqual({ status: 'skipped', reason: 'own_echo' });
    expect(await conversation(first.conversationId)).toMatchObject({
      aiAnsweredGeneration: first.generation,
      aiPendingGeneration: null,
    });
    const second = await say(customer, 'is there parking?');
    expect(await replies.process(second)).toMatchObject({ status: 'sent', batched: 1 });
    expect(sendsTo(customer)).toBe(1);
  });

  it('never deliverable: giving up keeps the confirmation visible and tells staff', async () => {
    const { customer, first, second, confirmation } = await unsentConfirmation();
    await makeDue(first.conversationId, AI_TURN_MAX_SWEEPS);
    const outcome = await processAiTurnSweep({
      aiReplies: recordingScheduler,
      publisher,
      logger,
      listDue: () => Promise.resolve([{ tenantId, conversationId: first.conversationId }]),
    });
    expect(outcome).toMatchObject({ abandoned: 1 });
    expect((await turnOf(first))?.status).toBe('FAILED');
    expect(await aiMessages(first.conversationId)).toEqual([
      expect.objectContaining({ id: confirmation.id, deliveryStatus: 'FAILED' }),
    ]);
    const note = await inTenant((tx) =>
      tx.message.findFirstOrThrow({
        where: { conversationId: first.conversationId, senderType: 'SYSTEM' },
      }),
    );
    expect(note.body).toBe(UNCONFIRMED_BOOKING_NOTE);
    expect((await replies.process(second)).status).toBe('superseded');
    expect(sendsTo(customer)).toBe(0);
  });

  it('sends at most three per run, then continues later without holding the lease', async () => {
    const customer = newCustomer();
    const jobs: DebounceJobPayload[] = [];
    for (let i = 0; i <= MAX_FLUSHES_PER_RUN + 1; i += 1) {
      jobs.push(await say(customer, `message ${String(i)}`));
    }
    const last = jobs.pop();
    if (last === undefined) throw new Error('expected a job');
    await inTenant(async (tx) => {
      for (const { conversationId, generation } of jobs) {
        const message = await tx.message.create({
          data: {
            tenantId,
            conversationId,
            senderType: 'AI',
            body: `confirmation ${String(generation)}`,
            deliveryStatus: 'QUEUED',
          },
        });
        await tx.aiReplyTurn.create({
          data: {
            tenantId,
            conversationId,
            generation,
            messageId: message.id,
            kind: 'booking',
            status: 'READY',
          },
        });
      }
    });
    expect(await replies.process(last)).toEqual({ status: 'busy' });
    expect(sendsTo(customer)).toBe(MAX_FLUSHES_PER_RUN);
    expect((await conversation(last.conversationId)).aiLeaseToken).toBeNull();
    expect(await replies.process(last)).toMatchObject({ status: 'sent', batched: 1 });
    expect(sendsTo(customer)).toBe(MAX_FLUSHES_PER_RUN + 2);
  });
});

describe('Monthly usage', () => {
  it('counts exactly like the Prisma query it replaced, in any session time zone', async () => {
    const { conversationId } = await say(newCustomer(), 'Hello');
    const sandbox = await say(newCustomer(), 'Hello');
    const at = new Date('2031-05-20T12:00:00.000Z');
    const monthStart = new Date('2031-05-01T00:00:00.000Z');
    const row = {
      tenantId,
      conversationId,
      senderType: 'AI',
      body: 'x',
      createdAt: monthStart,
    } as const;
    await inTenant(async (tx) => {
      await tx.conversation.update({
        where: { id: sandbox.conversationId },
        data: { isSandbox: true },
      });
      await tx.message.createMany({
        data: [
          row,
          { ...row, isVoiceReply: true },
          { ...row, createdAt: new Date(monthStart.getTime() - 1) },
          { ...row, senderType: 'AGENT' },
          { ...row, conversationId: sandbox.conversationId },
        ],
      });
    });
    const where = {
      tenantId,
      senderType: 'AI',
      createdAt: { gte: monthStart },
      conversation: { isSandbox: false },
    } as const;
    for (const zone of ['UTC', 'Asia/Yerevan', 'America/New_York']) {
      const usage = await inTenant(async (tx) => {
        await tx.$executeRaw`SELECT set_config('TimeZone', ${zone}, true)`;
        return getMonthlyUsage(tx, tenantId, at);
      });
      expect(usage).toEqual({ aiReplies: 2, voiceReplies: 1 });
      expect(usage).toEqual({
        aiReplies: await inTenant((tx) => tx.message.count({ where })),
        voiceReplies: await inTenant((tx) =>
          tx.message.count({ where: { ...where, isVoiceReply: true } }),
        ),
      });
    }
    // Later tests meter the real current month.
    await inTenant((tx) => tx.message.deleteMany({ where: { tenantId, createdAt: monthStart } }));
  });
});

describe('Cancelled drafts leave no trace', () => {
  /** A stored reply whose send was rejected: the draft waits for its retry. */
  async function withDraft() {
    const customer = newCustomer();
    const job = await say(customer, 'What time do you open?');
    const before = await conversation(job.conversationId);
    meta.failNextSendWith = rateLimited();
    await expect(replies.process(job)).rejects.toBeInstanceOf(MetaProviderError);
    const [draft] = await aiMessages(job.conversationId);
    if (draft === undefined) throw new Error('expected a draft');
    expect(draft.deliveryStatus).toBe('QUEUED');
    return { customer, job, draft, before };
  }

  async function expectGone(job: DebounceJobPayload, draftId: string) {
    expect(await turnOf(job)).toMatchObject({ status: 'CANCELLED', messageId: null });
    const page = InboxMessagePageSchema.parse(
      (
        await owner.agent
          .get(`/api/v1/inbox/conversations/${job.conversationId}/messages`)
          .expect(200)
      ).body,
    );
    expect(page.items.map((m) => m.id)).not.toContain(draftId);
  }

  it('an unsent draft changes neither the preview, the order nor the LLM history', async () => {
    const { job, draft, before } = await withDraft();
    const after = await conversation(job.conversationId);
    expect(after.lastMessageAt).toEqual(before.lastMessageAt);
    const dto = InboxConversationSchema.parse(
      (await owner.agent.get(`/api/v1/inbox/conversations/${job.conversationId}`).expect(200)).body,
    );
    expect(dto).toMatchObject({
      lastMessagePreview: 'What time do you open?',
      lastMessageSenderType: 'CUSTOMER',
    });
    const ctx = await inTenant((tx) =>
      loadTurnContext(tx, {
        tenantId,
        conversationId: job.conversationId,
        contactId: after.contactId,
        now: now(),
      }),
    );
    expect(JSON.stringify(ctx)).not.toContain(JSON.stringify(draft.body));
  });

  it('is deleted when a newer message supersedes it, and the retry is a clean no-op', async () => {
    const { customer, job, draft } = await withDraft();
    const used = (await inTenant((tx) => getMonthlyUsage(tx, tenantId, now()))).aiReplies;
    const next = await say(customer, 'and on Sunday?');
    const events = messageEvents(job.conversationId);
    expect(await replies.process(job)).toEqual({ status: 'superseded' });
    await expectGone(job, draft.id);
    expect(messageEvents(job.conversationId)).toBeGreaterThan(events);
    // The customer never got it, so it is not billed either.
    expect((await inTenant((tx) => getMonthlyUsage(tx, tenantId, now()))).aiReplies).toBe(used - 1);
    expect(await replies.process(next)).toMatchObject({ status: 'sent', batched: 2 });
    expect(sendsTo(customer)).toBe(1);
  });

  it('is deleted by a manual takeover, which makes open threads refetch', async () => {
    const { customer, job, draft } = await withDraft();
    const events = messageEvents(job.conversationId);
    await owner.agent
      .patch(`/api/v1/inbox/conversations/${job.conversationId}/mode`)
      .send({ mode: 'HUMAN' })
      .expect(200);
    await expectGone(job, draft.id);
    expect(messageEvents(job.conversationId)).toBeGreaterThan(events);
    expect(await replies.process(job)).toEqual({ status: 'already_settled' });
    expect(sendsTo(customer)).toBe(0);
  });

  it('is deleted when a human takes over while Meta rejects the send', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async () => {
      await owner.agent
        .patch(`/api/v1/inbox/conversations/${job.conversationId}/mode`)
        .send({ mode: 'HUMAN' })
        .expect(200);
      throw rateLimited();
    });
    expect(await replies.process(job)).toEqual({ status: 'skipped_human' });
    expect((await turnOf(job))?.status).toBe('CANCELLED');
    expect(await aiMessages(job.conversationId)).toHaveLength(0);
  });
});

describe('P2-3: a send is never repeated unless Meta provably rejected it', () => {
  const http = (httpStatus: number, notAccepted?: boolean) =>
    new MetaProviderError('http', 'x', {
      httpStatus,
      ...(notAccepted !== undefined && { notAccepted }),
    });

  it.each<[string, Error, string]>([
    ['429', rateLimited(), 'READY'],
    ['structured 5xx', http(503, true), 'READY'],
    ['no connection', new MetaProviderError('network', 'x', { notAccepted: true }), 'READY'],
    ['auth', new MetaProviderError('auth', 'x', { httpStatus: 401 }), 'FAILED'],
    ['closed window', new MetaProviderError('outside_window', 'x', { httpStatus: 400 }), 'FAILED'],
    ['bad request', new MetaProviderError('invalid_request', 'x', { httpStatus: 400 }), 'FAILED'],
    ['bare 5xx', http(502), 'AMBIGUOUS'],
    ['timeout', new MetaProviderError('timeout', 'x'), 'AMBIGUOUS'],
    ['dropped connection', new MetaProviderError('network', 'x'), 'AMBIGUOUS'],
    ['unreadable 2xx', new MetaProviderError('invalid_response', 'x'), 'AMBIGUOUS'],
    ['abort', new DOMException('aborted', 'AbortError'), 'AMBIGUOUS'],
    ['raw socket error', new TypeError('fetch failed'), 'AMBIGUOUS'],
  ])('%s → %s', async (_label, failure, status) => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValueOnce(failure);
    const attempt = replies.process(job);
    if (status === 'AMBIGUOUS') {
      expect(await attempt).toEqual({ status: 'ambiguous_send' });
    } else {
      await expect(attempt).rejects.toThrow();
    }
    expect((await turnOf(job))?.status).toBe(status);
    const [message] = await aiMessages(job.conversationId);
    expect(message?.deliveryStatus).toBe(status === 'READY' ? 'QUEUED' : 'FAILED');
    expect(alertsFor(AMBIGUOUS_SEND_ALERT, job.conversationId)).toHaveLength(
      status === 'AMBIGUOUS' ? 1 : 0,
    );
    // Only a provably rejected, retryable send ever goes out again.
    const again = await replies.process(job);
    expect(again.status).toBe(status === 'READY' ? 'sent' : 'already_settled');
    expect(sendsTo(customer)).toBe(status === 'READY' ? 1 : 0);
    expect((await conversation(job.conversationId)).aiPendingGeneration).toBeNull();
  });

  it('does not resend when saving a successful send fails, and alerts without PII', async () => {
    const customer = newCustomer();
    const text = 'sentinel private question';
    const job = await say(customer, text);
    // The unique index on external ids makes the "record" TX fail after the send.
    const taken = await inTenant((tx) =>
      tx.message.findFirstOrThrow({
        where: { externalMessageId: { not: null } },
        select: { externalMessageId: true },
      }),
    );
    const send = vi
      .spyOn(meta, 'sendTextMessage')
      .mockResolvedValueOnce({ externalMessageId: taken.externalMessageId ?? '' });
    await expect(replies.process(job)).rejects.toThrow();
    expect((await turnOf(job))?.status).toBe('SEND_ATTEMPTED');
    expect(await replies.process(job)).toEqual({ status: 'ambiguous_send' });
    expect(await replies.process(job)).toEqual({ status: 'already_settled' });
    expect(send).toHaveBeenCalledTimes(1);
    const alerts = alertsFor(AMBIGUOUS_SEND_ALERT, job.conversationId);
    expect(alerts).toHaveLength(1);
    const [message] = await aiMessages(job.conversationId);
    expect(message?.deliveryStatus).toBe('FAILED');
    expect(alerts[0]).not.toContain(customer);
    expect(alerts[0]).not.toContain(text);
    expect(alerts[0]).not.toContain(message?.body);
    expect(alerts[0]).not.toContain(taken.externalMessageId);
  });

  it('recognises the echo of an ambiguous send, but not the owner’s own words', async () => {
    const customer = newCustomer('INSTAGRAM');
    const job = await say(customer, 'Hello');
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValueOnce(new MetaProviderError('timeout', 'x'));
    await replies.process(job);
    const [message] = await aiMessages(job.conversationId);
    const echo = echoEvent(customer, message?.body ?? '');
    expect(await inbound.process(echo)).toEqual({ status: 'skipped', reason: 'own_echo' });
    expect((await turnOf(job))?.status).toBe('SENT');
    expect((await aiMessages(job.conversationId))[0]).toMatchObject({
      deliveryStatus: 'SENT',
      externalMessageId: echo.event.externalMessageId,
    });
    expect((await conversation(job.conversationId)).mode).toBe('AI');

    // Same text again: nothing unrecorded is left, so this is the owner.
    const owned = await inbound.process(echoEvent(customer, message?.body ?? ''));
    expect(owned.status).toBe('handoff');
    expect((await conversation(job.conversationId)).mode).toBe('HUMAN');
  });

  it('on WhatsApp the same words come from the owner’s phone and pause the AI', async () => {
    const customer = newCustomer();
    const job = await say(customer, 'Hello');
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValueOnce(new MetaProviderError('timeout', 'x'));
    await replies.process(job);
    const [message] = await aiMessages(job.conversationId);
    const owned = await inbound.process(echoEvent(customer, message?.body ?? ''));
    expect(owned.status).toBe('handoff');
    expect((await turnOf(job))?.status).toBe('AMBIGUOUS');
    expect((await conversation(job.conversationId)).mode).toBe('HUMAN');
  });

  it('does not heal by text once the attempt is older than five minutes', async () => {
    const customer = newCustomer('INSTAGRAM');
    const job = await say(customer, 'Hello');
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValueOnce(new MetaProviderError('timeout', 'x'));
    await replies.process(job);
    const { conversationId, generation } = job;
    await inTenant((tx) =>
      tx.aiReplyTurn.update({
        where: { conversationId_generation: { conversationId, generation } },
        data: { sendAttemptedAt: new Date(Date.now() - 6 * 60_000) },
      }),
    );
    const [message] = await aiMessages(conversationId);
    const outcome = await inbound.process(echoEvent(customer, message?.body ?? ''));
    expect(outcome.status).toBe('handoff');
  });

  it('an echo that arrives before the send returns is not recorded twice', async () => {
    const customer = newCustomer('INSTAGRAM');
    const job = await say(customer, 'Hello');
    const externalMessageId = `wamid.race-${randomUUID()}`;
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async (input) => {
      const echo = echoEvent(customer, input.text);
      echo.event.externalMessageId = externalMessageId;
      expect((await inbound.process(echo)).status).toBe('skipped');
      return { externalMessageId };
    });
    expect((await replies.process(job)).status).toBe('sent');
    expect(await aiMessages(job.conversationId)).toEqual([
      expect.objectContaining({ deliveryStatus: 'SENT', externalMessageId }),
    ]);
    expect((await conversation(job.conversationId)).mode).toBe('AI');
  });
});

describe('Voice notes are isolated from the text reply', () => {
  it('a failed voice note leaves a sent text reply, no retry and no stored file', async () => {
    await inTenant((tx) =>
      tx.subscription.update({
        where: { tenantId },
        data: { plan: 'BUSINESS_VIP', status: 'ACTIVE', trialEndsAt: null },
      }),
    );
    await owner.agent
      .patch('/api/v1/ai-config')
      .send({ voiceReplyEnabled: true, voiceId: 'nova' })
      .expect(200);
    const customer = newCustomer();
    const job = await say(customer, 'What time do you open tomorrow?');
    const audio = vi
      .spyOn(meta, 'sendAudioMessage')
      .mockRejectedValueOnce(new MetaProviderError('timeout', 'x'));
    const deleted = vi.spyOn(storage, 'deleteObject');
    expect(await replies.process(job)).toMatchObject({ status: 'sent', voice: false });
    expect(audio).toHaveBeenCalledTimes(1);
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(await aiMessages(job.conversationId)).toEqual([
      expect.objectContaining({
        deliveryStatus: 'SENT',
        isVoiceReply: false,
        mediaStorageKey: null,
      }),
    ]);
    expect(await replies.process(job)).toEqual({ status: 'already_sent' });
    expect(sendsTo(customer)).toBe(1);
  });
});

describe('Batch 6: photos and voice notes cannot take every reply slot', () => {
  const setVision = (visionEnabled: boolean) =>
    owner.agent
      .patch('/api/v1/ai-config')
      .send({ visionEnabled, voiceReplyEnabled: false })
      .expect(200);

  beforeEach(async () => {
    await setVision(true);
  });

  /** Files that belong to the same turn as `job`, oldest first. Returns their message ids. */
  async function attachMedia(job: DebounceJobPayload, kinds: ('IMAGE' | 'AUDIO')[]) {
    const ids: string[] = [];
    for (const [i, contentType] of kinds.entries()) {
      const key = `tenants/${tenantId}/media/${randomUUID()}.${contentType === 'AUDIO' ? 'ogg' : 'png'}`;
      const mimeType = contentType === 'AUDIO' ? 'audio/ogg' : 'image/png';
      await storage.putObject({ key, contentType: mimeType, body: Buffer.from(`file-${key}`) });
      const message = await inTenant((tx) =>
        tx.message.create({
          data: {
            tenantId,
            conversationId: job.conversationId,
            senderType: 'CUSTOMER',
            contentType,
            body: '',
            aiGeneration: job.generation,
            mediaStorageKey: key,
            mediaMimeType: mimeType,
            mediaMetadata: { sentAt: '2026-12-26T10:00:00.000Z' },
            createdAt: new Date(Date.now() + i),
          },
          select: { id: true },
        }),
      );
      ids.push(message.id);
    }
    return ids;
  }

  const mediaRows = (conversationId: string) =>
    inTenant((tx) =>
      tx.message.findMany({
        where: { conversationId, contentType: { in: ['IMAGE', 'AUDIO'] } },
        select: { id: true, mediaTranscript: true, mediaMetadata: true },
      }),
    );

  const fullGate = () => {
    const mediaGate = createKeyedGate({ perKey: 1 });
    const free = mediaGate.tryAcquire(tenantId);
    if (free === null) throw new Error('gate should have been empty');
    return { mediaGate, free };
  };

  it('opens 5 files per turn, voice first, then the newest; the rest is never opened', async () => {
    const analyze = vi.spyOn(MockMediaProvider.prototype, 'analyzeImage');
    const transcribe = vi.spyOn(MockMediaProvider.prototype, 'transcribeAudio');
    const generate = vi.spyOn(llm, 'generateReply');
    const customer = newCustomer();
    const job = await say(customer, 'What do you think?');
    const ids = await attachMedia(job, [
      'AUDIO',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'AUDIO',
      'IMAGE',
    ]);
    expect((await replies.process(job)).status).toBe('sent');
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(analyze).toHaveBeenCalledTimes(3);
    const rows = await mediaRows(job.conversationId);
    const opened = rows.filter((r) => r.mediaTranscript !== null).map((r) => r.id);
    expect(new Set(opened)).toEqual(new Set([ids[0], ids[6], ids[7], ids[5], ids[4]]));
    for (const row of rows) {
      expect(row.mediaMetadata).toEqual({
        sentAt: '2026-12-26T10:00:00.000Z', // kept
        ...(!opened.includes(row.id) && { aiSkipped: true }),
      });
    }
    expect(generate.mock.calls[0]?.[0].userMessage).toContain('also sent 3 more files');
  });

  it('a superseding turn does not open files skipped before it', async () => {
    const customer = newCustomer();
    const first = await say(customer, 'Look');
    await attachMedia(
      first,
      Array.from({ length: 8 }, () => 'IMAGE' as const),
    );
    const held = holdLlm();
    const running = replies.process(first);
    await held.started;
    const second = await say(customer, 'And this?');
    held.release();
    expect(await running).toEqual({ status: 'superseded' });

    const analyze = vi.spyOn(MockMediaProvider.prototype, 'analyzeImage');
    const generate = vi.spyOn(llm, 'generateReply');
    // Nothing left to open, so it does not need a slot either.
    const { mediaGate } = fullGate();
    expect((await repliesWith({ mediaGate }).process(second)).status).toBe('sent');
    expect(analyze).not.toHaveBeenCalled();
    expect(generate.mock.calls[0]?.[0].userMessage).toContain('also sent 3 more files');
  });

  it('steps aside without a slot: no sweep, no lost quota alert; text goes on', async () => {
    const generate = vi.spyOn(llm, 'generateReply');
    const { mediaGate, free } = fullGate();
    const processor = repliesWith({ mediaGate });
    const customer = newCustomer();
    const job = await say(customer, 'Look at this');
    await attachMedia(job, ['IMAGE']);
    await makeDue(job.conversationId);
    // The plan is at its 80% mark: the monthly alert is still unclaimed.
    await inTenant(async (tx) => {
      await tx.subscription.update({
        where: { tenantId },
        data: { plan: 'STARTER', status: 'ACTIVE', trialEndsAt: null, quotaAlert80Period: null },
      });
      const used = (await getMonthlyUsage(tx, tenantId, now())).aiReplies;
      await tx.message.createMany({
        data: Array.from({ length: 1_200 - used }, () => ({
          tenantId,
          conversationId: job.conversationId,
          senderType: 'AI' as const,
          body: 'seeded',
          deliveryStatus: 'SENT' as const,
        })),
      });
    });
    const alertPeriod = () =>
      inTenant(
        async (tx) =>
          (await tx.subscription.findUniqueOrThrow({ where: { tenantId } })).quotaAlert80Period,
      );

    expect(await processor.process(job)).toEqual({ status: 'busy' });
    expect(generate).not.toHaveBeenCalled();
    expect(await alertPeriod()).toBeNull();
    const waiting = await conversation(job.conversationId);
    expect(waiting).toMatchObject({
      aiPendingGeneration: job.generation,
      aiPendingSweeps: 0,
      aiLeaseToken: null,
    });
    expect(waiting.aiPendingDueAt?.getTime()).toBeGreaterThan(Date.now() + 30_000);

    const other = newCustomer();
    expect((await processor.process(await say(other, 'Hello'))).status).toBe('sent');
    // The text turn claimed the alert; give it back to see the photo turn claim it.
    await inTenant((tx) =>
      tx.subscription.update({ where: { tenantId }, data: { quotaAlert80Period: null } }),
    );
    free();
    expect((await processor.process(job)).status).toBe('sent');
    expect(await alertPeriod()).not.toBeNull();
    await inTenant((tx) => tx.message.deleteMany({ where: { body: 'seeded' } }));
  });

  it('needs no slot while photo and voice understanding is off', async () => {
    await setVision(false);
    const { mediaGate } = fullGate();
    const customer = newCustomer();
    const job = await say(customer, 'Look at this');
    await attachMedia(job, ['IMAGE']);
    expect((await repliesWith({ mediaGate }).process(job)).status).toBe('sent');
  });

  it('frees the slot when the turn fails', async () => {
    const mediaGate = createKeyedGate({ perKey: 1 });
    const processor = repliesWith({ mediaGate });
    const customer = newCustomer();
    const job = await say(customer, 'Look at this');
    await attachMedia(job, ['IMAGE']);
    vi.spyOn(llm, 'generateReply').mockRejectedValueOnce(new Error('boom'));
    await expect(processor.process(job, { finalAttempt: false })).rejects.toThrow('boom');
    const slot = mediaGate.tryAcquire(tenantId);
    expect(slot).not.toBeNull();
    slot?.();
    expect((await processor.process(job)).status).toBe('sent');
  });

  it('5 chats with 10 photos each: a text chat is answered meanwhile, then all of them', async () => {
    const prefix = `test-media-${randomUUID()}`;
    const connection = createBullConnection(REDIS_URL, 'worker', logger);
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const scheduler = createAiReplyScheduler({ connection: producer, prefix, logger });
    const gate = createGate();
    const provider = new MockMediaProvider();
    const analyzeImage = provider.analyzeImage.bind(provider); // the original, not the spy
    const analyze = vi
      .spyOn(MockMediaProvider.prototype, 'analyzeImage')
      .mockImplementation(async (input, signal) => {
        await gate.opened;
        return analyzeImage(input, signal);
      });
    const worker = createDebouncedReplyWorker({
      connection,
      prefix,
      processor: replies,
      logger,
      busyRetryDelayMs: 300,
    });
    try {
      const jobs: { customer: string; job: DebounceJobPayload }[] = [];
      for (let i = 0; i < 5; i += 1) {
        const customer = newCustomer();
        const job = await say(customer, 'Which one suits me?');
        await attachMedia(
          job,
          Array.from({ length: 10 }, () => 'IMAGE' as const),
        );
        jobs.push({ customer, job });
      }
      for (const { job } of jobs) await scheduler.schedule(job, 0);
      await vi.waitFor(() => {
        expect(analyze).toHaveBeenCalled();
      });
      const texter = newCustomer();
      await scheduler.schedule(await say(texter, 'What time do you open?'), 0);
      await vi.waitFor(
        () => {
          expect(sendsTo(texter)).toBe(1);
        },
        { timeout: 5_000, interval: 20 },
      );
      expect(jobs.map(({ customer }) => sendsTo(customer))).toEqual([0, 0, 0, 0, 0]);

      gate.open();
      await vi.waitFor(
        () => {
          expect(jobs.map(({ customer }) => sendsTo(customer))).toEqual([1, 1, 1, 1, 1]);
        },
        { timeout: 20_000, interval: 50 },
      );
      expect(analyze).toHaveBeenCalledTimes(25);
      for (const { job } of jobs) {
        expect((await conversation(job.conversationId)).aiPendingSweeps).toBe(0);
      }
    } finally {
      gate.open();
      await worker.close();
      await scheduler.close();
      const keys = await producer.keys(`${prefix}:*`);
      if (keys.length > 0) await producer.del(...keys);
      await closeRedis(connection);
      await closeRedis(producer);
    }
  }, 60_000);
});
