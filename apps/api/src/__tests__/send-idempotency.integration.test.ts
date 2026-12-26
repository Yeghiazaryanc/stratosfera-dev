import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  BOOKING_REMINDERS_QUEUE,
  ENGAGEMENT_QUEUE,
  ErrorResponseSchema,
  InboxMessagePageSchema,
  type MetaChannelType,
  type MetaInboundJobPayload,
  type ReminderJobPayload,
  SendAgentMessageResponseSchema,
} from '@stratosfera/shared';
import { Queue, QueueEvents } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { closeRedis, createBullConnection } from '../lib/redis';
import {
  type ReminderDispatcher,
  createBookingReminderWorker,
  createReminderDispatcher,
  processReminderJob,
} from '../modules/bookings/reminder-worker';
import { claimReminder } from '../modules/bookings/reminder-claims';
import {
  type EngagementMessage,
  createEngagementDispatcher,
} from '../modules/engagement/engagement-dispatcher';
import { createEngagementWorker, processReviewJob } from '../modules/engagement/engagement-worker';
import {
  createRecordingInboxPublisher,
  createRedisInboxPublisher,
} from '../modules/inbox/inbox-events';
import { createMetaInboundProcessor } from '../modules/meta/meta-inbound-worker';
import { createMetaOutbound } from '../modules/meta/meta-outbound';
import {
  AMBIGUOUS_SEND_ALERT,
  META_HTTP_TIMEOUT_MS,
  MetaProviderError,
} from '../modules/meta/meta-provider';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { SEND_STALE_MS } from '../modules/meta/outbound-message';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createCapturingLogger,
  createMemoryRateLimiter,
  createRecordingEngagementScheduler,
  createTestStorage,
} from './helpers/test-app';

const REDIS_URL = z.string().parse(process.env.REDIS_URL);
const now = () => new Date();
const { logger, output } = createCapturingLogger();
const meta = new MockMetaProvider({ instance: `idem-${randomUUID().slice(0, 6)}` });
const mail = new MockEmailProvider();
const publisher = createRecordingInboxPublisher();
const engagement = createRecordingEngagementScheduler();
const app = buildTestApp({
  logger,
  metaProvider: meta,
  inboxPublisher: publisher,
  engagementScheduler: engagement,
  emailProvider: mail,
});
const fixtures = new TestFixtures();

const outbound = createMetaOutbound({
  metaProvider: meta,
  cipher: TEST_TOKEN_CIPHER,
  publisher,
  templates: { reminder: 'appointment_reminder', review: 'review_request' },
  logger,
});
const dispatcher = createReminderDispatcher({ logger, emailProvider: mail, meta: outbound });
const engagementDispatcher = createEngagementDispatcher({
  logger,
  emailProvider: mail,
  meta: outbound,
});
const inbound = createMetaInboundProcessor({
  metaProvider: meta,
  cipher: TEST_TOKEN_CIPHER,
  storage: createTestStorage(),
  aiReplies: { schedule: () => Promise.resolve() },
  senderRateLimit: {
    limiter: createMemoryRateLimiter(),
    rule: { limit: 1_000, windowSec: 600 },
  },
  engagement,
  publisher,
  logger,
  now,
});

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;
let tenantId: string;
const accountIds: Record<MetaChannelType, string> = { WHATSAPP: '', INSTAGRAM: '' };
let resourceId: string;
let customerSeq = 0;

const inTenant = <T>(fn: Parameters<typeof withTenantContext<T>>[1]) =>
  withTenantContext(tenantId, fn);

const timeout = () => new MetaProviderError('timeout', 'x');
const rateLimited = () => new MetaProviderError('rate_limited', 'x', { httpStatus: 429 });
/** Everything after which the message may have been delivered. */
const UNKNOWN_OUTCOMES: [string, () => Error][] = [
  ['timeout', timeout],
  ['bare 5xx', () => new MetaProviderError('http', 'x', { httpStatus: 502, notAccepted: false })],
  ['unreadable 200', () => new MetaProviderError('invalid_response', 'x', { httpStatus: 200 })],
  ['unexpected error', () => new TypeError('boom')],
];

interface Chat {
  channelType: MetaChannelType;
  customer: string;
  conversationId: string;
  contactId: string;
}

async function newChat(channelType: MetaChannelType = 'WHATSAPP'): Promise<Chat> {
  customerSeq += 1;
  const customer = `37455${String(customerSeq).padStart(6, '0')}`;
  await inbound.process({
    correlationId: `c-${randomUUID()}`,
    event: {
      kind: 'customer_message',
      channelType,
      accountId: accountIds[channelType],
      externalMessageId: `wamid.${randomUUID()}`,
      timestamp: new Date().toISOString(),
      from: customer,
      profileName: null,
      contentType: 'TEXT',
      text: 'Hello',
      media: null,
    },
  });
  const contact = await inTenant((tx) =>
    tx.contact.findFirstOrThrow({
      where: { externalUserId: customer },
      select: { id: true, conversations: { select: { id: true } } },
    }),
  );
  const conversationId = contact.conversations[0]?.id;
  if (conversationId === undefined) throw new Error('expected a conversation');
  return { channelType, customer, conversationId, contactId: contact.id };
}

function echo(chat: Chat, text: string, externalMessageId = `wamid.echo-${randomUUID()}`) {
  const payload: MetaInboundJobPayload = {
    correlationId: `c-${randomUUID()}`,
    event: {
      kind: 'echo',
      channelType: chat.channelType,
      accountId: accountIds[chat.channelType],
      externalMessageId,
      timestamp: new Date().toISOString(),
      recipientId: chat.customer,
      contentType: 'TEXT',
      text,
    },
  };
  return inbound.process(payload);
}

async function reminderFor(
  chat: Chat,
  data: { email?: string } = {},
): Promise<ReminderJobPayload & { startAt: string }> {
  const startAt = new Date(Date.now() + 24 * 3_600_000 + customerSeq * 3_600_000);
  const booking = await inTenant(async (tx) => {
    if (data.email !== undefined) {
      await tx.contact.update({ where: { id: chat.contactId }, data: { email: data.email } });
    }
    return tx.booking.create({
      data: {
        tenantId,
        contactId: chat.contactId,
        conversationId: chat.conversationId,
        resourceId,
        status: 'CONFIRMED',
        startAt,
        endAt: new Date(startAt.getTime() + 1_800_000),
        idempotencyKey: `test:${randomUUID()}`,
      },
    });
  });
  return {
    tenantId,
    bookingId: booking.id,
    kind: '24h',
    startAt: startAt.toISOString(),
    correlationId: `c-${randomUUID()}`,
  };
}

const claimsOf = (bookingId: string) =>
  inTenant((tx) =>
    tx.bookingReminderSend.findMany({ where: { bookingId }, orderBy: { startAt: 'asc' } }),
  );
const conversation = (id: string) =>
  inTenant((tx) => tx.conversation.findUniqueOrThrow({ where: { id } }));
/** Everything in the thread the business side sent. */
const outgoing = (conversationId: string) =>
  inTenant((tx) =>
    tx.message.findMany({
      where: { conversationId, senderType: { in: ['AI', 'AGENT'] } },
      orderBy: { createdAt: 'asc' },
    }),
  );
const sendsTo = (chat: Chat) =>
  meta.sentMessages.filter((m) => m.recipientId === chat.customer).length;
const emailsTo = (email: string) => mail.deliveries.filter((d) => d.to === email).length;
const alertsFor = (id: string) =>
  output()
    .split('\n')
    .filter((line) => line.includes(`"alert":"${AMBIGUOUS_SEND_ALERT}"`) && line.includes(id));

function openClaim(payload: ReminderJobPayload, ageMs: number) {
  return inTenant((tx) =>
    tx.bookingReminderSend.create({
      data: {
        tenantId,
        bookingId: payload.bookingId,
        kind: payload.kind,
        startAt: new Date(payload.startAt),
        claimedAt: new Date(Date.now() - ageMs),
      },
    }),
  );
}

function post(chat: Chat, body: object, agent = owner.agent) {
  return agent.post(`/api/v1/inbox/conversations/${chat.conversationId}/messages`).send(body);
}
const newKey = () => `web:${randomUUID()}`;

function age(messageId: string, ms: number) {
  return inTenant((tx) =>
    tx.message.update({
      where: { id: messageId },
      data: { createdAt: new Date(Date.now() - ms) },
    }),
  );
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'idempotency');
  tenantId = owner.me.tenant.id;
  const connected = await owner.agent
    .post('/api/v1/channels/meta/whatsapp/connect')
    .send({ method: 'mock', coexistence: true })
    .expect(200);
  const account = z.object({ externalAccountId: z.string() });
  accountIds.WHATSAPP = account.parse(connected.body).externalAccountId;
  const direct = await owner.agent
    .post('/api/v1/channels/meta/instagram/connect')
    .send({ method: 'mock' })
    .expect(200);
  accountIds.INSTAGRAM = account.parse(direct.body).externalAccountId;
  resourceId = (
    await inTenant((tx) =>
      tx.bookingResource.create({ data: { tenantId, name: 'Chair', unitCapacity: 100 } }),
    )
  ).id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('Reminders', () => {
  it('parallel runs of one reminder send it once, without a false alert', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    const outcomes = await Promise.all(
      [1, 2, 3, 4].map(() => processReminderJob(payload, { dispatcher })),
    );
    expect(outcomes.filter((o) => o.status === 'sent')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'skipped')).toHaveLength(3);
    expect(sendsTo(chat)).toBe(1);
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'SENT' }]);
    expect(await processReminderJob(payload, { dispatcher, isRerun: true })).toEqual({
      status: 'skipped',
      reason: 'already_sent',
    });
    expect((await outgoing(chat.conversationId)).map((m) => m.deliveryStatus)).toEqual(['SENT']);
  });

  it('a fresh open claim is another worker: skipped silently and left alone', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    await openClaim(payload, 5_000);
    expect(await processReminderJob(payload, { dispatcher })).toEqual({
      status: 'skipped',
      reason: 'in_flight',
    });
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'SENDING' }]);
    expect(sendsTo(chat)).toBe(0);
  });

  it.each([
    ['a re-run finds its own fresh claim', 5_000, true],
    ['the claim is stale', SEND_STALE_MS, false],
  ])('interrupted send (%s): recorded once, never sent', async (_name, ageMs, isRerun) => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    await openClaim(payload, ageMs);
    const outcomes = await Promise.all(
      [1, 2].map(() => processReminderJob(payload, { dispatcher, isRerun })),
    );
    // Only the run that changed the row reports it, so there is one alert.
    expect(outcomes.filter((o) => o.status === 'unconfirmed')).toHaveLength(1);
    expect(outcomes).toContainEqual({ status: 'skipped', reason: 'already_sent' });
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'AMBIGUOUS' }]);
    expect(sendsTo(chat)).toBe(0);
  });

  it('a slow worker corrects AMBIGUOUS to SENT, but cannot delete a recorded outcome', async () => {
    const chat = await newChat();
    const slow = (finish: () => Promise<{ delivery: string }>): ReminderDispatcher => ({
      async dispatch() {
        await inTenant((tx) =>
          tx.bookingReminderSend.updateMany({
            where: { bookingId: payload.bookingId },
            data: { status: 'AMBIGUOUS' },
          }),
        );
        return finish();
      },
    });
    const payload = await reminderFor(chat);
    await expect(
      processReminderJob(payload, { dispatcher: slow(() => Promise.reject(rateLimited())) }),
    ).rejects.toThrow();
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'AMBIGUOUS' }]);

    await inTenant((tx) =>
      tx.bookingReminderSend.deleteMany({ where: { bookingId: payload.bookingId } }),
    );
    await processReminderJob(payload, {
      dispatcher: slow(() => Promise.resolve({ delivery: 'whatsapp' })),
    });
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'SENT' }]);
  });

  it('a provable rejection is retried and sent once', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    meta.failNextSendWith = rateLimited();
    await expect(processReminderJob(payload, { dispatcher })).rejects.toThrow();
    expect(await claimsOf(payload.bookingId)).toEqual([]);
    expect(await outgoing(chat.conversationId)).toEqual([]);
    expect(await processReminderJob(payload, { dispatcher, isRerun: true })).toEqual({
      status: 'sent',
    });
    expect(sendsTo(chat)).toBe(1);
  });

  it.each(UNKNOWN_OUTCOMES)('%s: no retry and no email', async (_name, error) => {
    const chat = await newChat();
    const email = `unknown-${randomUUID()}@example.com`;
    const payload = await reminderFor(chat, { email });
    const send = vi.spyOn(meta, 'sendTextMessage').mockRejectedValue(error());
    expect(await processReminderJob(payload, { dispatcher })).toEqual({ status: 'unconfirmed' });
    expect(await processReminderJob(payload, { dispatcher, isRerun: true })).toEqual({
      status: 'skipped',
      reason: 'already_sent',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(emailsTo(email)).toBe(0);
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'AMBIGUOUS' }]);
    expect((await outgoing(chat.conversationId)).map((m) => m.deliveryStatus)).toEqual(['FAILED']);
  });

  it('a permanent rejection falls back to one email, also when the email is retried', async () => {
    const chat = await newChat();
    const email = `fallback-${randomUUID()}@example.com`;
    const payload = await reminderFor(chat, { email });
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValue(
      new MetaProviderError('invalid_request', 'x', { httpStatus: 400 }),
    );
    // Resend accepted the first request, but the answer got lost.
    const send = mail.send.bind(mail);
    vi.spyOn(mail, 'send').mockImplementationOnce(async (message) => {
      await send(message);
      throw new Error('connection reset');
    });
    await expect(processReminderJob(payload, { dispatcher })).rejects.toThrow('connection reset');
    expect(await processReminderJob(payload, { dispatcher, isRerun: true })).toEqual({
      status: 'sent',
    });
    expect(emailsTo(email)).toBe(1);
    expect(await outgoing(chat.conversationId)).toEqual([]);
  });

  it('does not send again when Meta accepted but saving the message failed', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    const taken = await inTenant((tx) =>
      tx.message.findFirstOrThrow({ where: { externalMessageId: { not: null } } }),
    );
    // The unique index on external ids makes the record TX fail.
    const send = vi
      .spyOn(meta, 'sendTextMessage')
      .mockResolvedValue({ externalMessageId: taken.externalMessageId ?? '' });
    expect(await processReminderJob(payload, { dispatcher })).toEqual({ status: 'sent' });
    await processReminderJob(payload, { dispatcher, isRerun: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(alertsFor(chat.conversationId)).toHaveLength(1);
  });

  it('canceled and rescheduled bookings: old jobs are skipped, the new time is sent', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    await processReminderJob(payload, { dispatcher });
    const moved = new Date(Date.parse(payload.startAt) + 40 * 24 * 3_600_000);
    await inTenant((tx) =>
      tx.booking.update({
        where: { id: payload.bookingId },
        data: { startAt: moved, endAt: new Date(moved.getTime() + 1_800_000) },
      }),
    );
    expect(await processReminderJob(payload, { dispatcher })).toEqual({
      status: 'skipped',
      reason: 'rescheduled',
    });
    const next = { ...payload, startAt: moved.toISOString() };
    expect(await processReminderJob(next, { dispatcher })).toEqual({ status: 'sent' });
    expect(sendsTo(chat)).toBe(2);
    await inTenant((tx) =>
      tx.booking.update({ where: { id: payload.bookingId }, data: { status: 'CANCELLED' } }),
    );
    expect(await processReminderJob({ ...next, kind: '2h' }, { dispatcher })).toEqual({
      status: 'skipped',
      reason: 'not_confirmed',
    });
    expect(await claimsOf(payload.bookingId)).toHaveLength(2);
  });

  it('is still sent while a human handles the chat, without changing the mode', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    await owner.agent
      .patch(`/api/v1/inbox/conversations/${chat.conversationId}/mode`)
      .send({ mode: 'HUMAN' })
      .expect(200);
    expect(await processReminderJob(payload, { dispatcher })).toEqual({ status: 'sent' });
    expect(await conversation(chat.conversationId)).toMatchObject({
      mode: 'HUMAN',
      aiPausedUntil: null,
    });
  });

  it.each([
    ['success', null],
    ['timeout', timeout],
  ])('an echo that arrives before the %s counts as sent and keeps the AI on', async (_n, fail) => {
    const chat = await newChat('INSTAGRAM');
    const payload = await reminderFor(chat);
    const externalMessageId = `wamid.race-${randomUUID()}`;
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async (input) => {
      expect(await echo(chat, input.text, externalMessageId)).toEqual({
        status: 'skipped',
        reason: 'own_echo',
      });
      if (fail !== null) throw fail();
      return { externalMessageId };
    });
    expect(await processReminderJob(payload, { dispatcher })).toEqual({ status: 'sent' });
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'SENT' }]);
    expect(await outgoing(chat.conversationId)).toMatchObject([
      { senderType: 'AI', deliveryStatus: 'SENT', externalMessageId },
    ]);
    expect((await conversation(chat.conversationId)).mode).toBe('AI');
    expect(alertsFor(chat.conversationId)).toHaveLength(0);
  });

  it('claims again when the other claim was released right before it could be read', async () => {
    const payload = await reminderFor(await newChat());
    const key = {
      tenantId,
      bookingId: payload.bookingId,
      kind: payload.kind,
      startAt: new Date(payload.startAt),
    };
    /** The first `conflicts` inserts hit a claim that is gone by the time it is read. */
    const claim = (conflicts: number) =>
      inTenant((tx) => {
        let left = conflicts;
        const table = new Proxy(tx.bookingReminderSend, {
          get(target, property): unknown {
            if (property === 'createMany' && left > 0) {
              left -= 1;
              return () => Promise.resolve({ count: 0 });
            }
            return Reflect.get(target, property);
          },
        });
        const racing = new Proxy(tx, {
          get: (target, property): unknown =>
            property === 'bookingReminderSend' ? table : Reflect.get(target, property),
        });
        return claimReminder(racing, key, { isRerun: false, now: new Date() });
      });
    await expect(claim(Number.POSITIVE_INFINITY)).rejects.toThrow('kept changing');
    expect(await claimsOf(payload.bookingId)).toEqual([]);
    expect(await claim(1)).toBe('claimed');
    expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'SENDING' }]);
  });
});

describe('Workers (real Redis queues)', () => {
  it('alerts once on an unknown outcome, retries a rejection, and detects a stalled job', async () => {
    const prefix = `test-idem-${randomUUID()}`;
    const connection = createBullConnection(REDIS_URL, 'worker', logger);
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const events = createBullConnection(REDIS_URL, 'worker', logger);
    const queue = new Queue(BOOKING_REMINDERS_QUEUE, { connection: producer, prefix });
    const reviews = new Queue(ENGAGEMENT_QUEUE, { connection: producer, prefix });
    const queueEvents = new QueueEvents(BOOKING_REMINDERS_QUEUE, { connection: events, prefix });
    const reviewEvents = new QueueEvents(ENGAGEMENT_QUEUE, {
      connection: events.duplicate(),
      prefix,
    });
    const options = { attempts: 3, backoff: { type: 'fixed', delay: 10 } };

    const lost = await newChat();
    const lostReminder = await reminderFor(lost);
    const busy = await newChat();
    const busyReminder = await reminderFor(busy);
    const stalled = await newChat();
    const stalledReminder = await reminderFor(stalled);
    await openClaim(stalledReminder, 5_000);

    const worker = createBookingReminderWorker({ connection, prefix, dispatcher, logger });
    const reviewWorker = createEngagementWorker({
      connection,
      prefix,
      dispatcher: engagementDispatcher,
      logger,
    });
    const run = async (payload: ReminderJobPayload, stalls = 0): Promise<unknown> => {
      const job = await queue.add('booking-reminder', payload, { ...options, delay: 200 });
      // What BullMQ's stalled check leaves behind; `attemptsMade` stays 0.
      if (stalls > 0) await producer.hset(queue.toKey(job.id ?? ''), 'stc', String(stalls));
      return job.waitUntilFinished(queueEvents, 10_000);
    };
    try {
      await Promise.all([queueEvents.waitUntilReady(), reviewEvents.waitUntilReady()]);
      const send = vi.spyOn(meta, 'sendTextMessage');
      send.mockRejectedValueOnce(timeout());
      expect(await run(lostReminder)).toEqual({ status: 'unconfirmed' });
      expect(send).toHaveBeenCalledTimes(1);
      const alerts = alertsFor(lostReminder.bookingId);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).not.toContain(lost.customer);

      send.mockRejectedValueOnce(rateLimited());
      expect(await run(busyReminder)).toEqual({ status: 'sent' });
      expect(sendsTo(busy)).toBe(1);
      expect(alertsFor(busyReminder.bookingId)).toHaveLength(0);

      expect(await run(stalledReminder, 1)).toEqual({ status: 'unconfirmed' });
      expect(sendsTo(stalled)).toBe(0);
      expect(alertsFor(stalledReminder.bookingId)).toHaveLength(1);

      send.mockRejectedValueOnce(timeout());
      const review = await reviewFor(lostReminder);
      const job = await reviews.add('engagement', review, options);
      expect(await job.waitUntilFinished(reviewEvents, 10_000)).toEqual({ status: 'unconfirmed' });
      expect(alertsFor(review.correlationId)).toHaveLength(1);
    } finally {
      await worker.close();
      await reviewWorker.close();
      await queueEvents.close();
      await reviewEvents.close();
      await queue.obliterate({ force: true });
      await reviews.obliterate({ force: true });
      await queue.close();
      await reviews.close();
      await closeRedis(connection);
      await closeRedis(producer);
      await closeRedis(events);
    }
  });

  it('settles an open claim only when the job will not run again', async () => {
    const prefix = `test-idem-${randomUUID()}`;
    const connection = createBullConnection(REDIS_URL, 'worker', logger);
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const queue = new Queue(BOOKING_REMINDERS_QUEUE, { connection: producer, prefix });
    const stalledOut = await reminderFor(await newChat());
    const lastAttempt = await reminderFor(await newChat());
    const retryAhead = await reminderFor(await newChat());

    await openClaim(stalledOut, 5_000);
    const job = await queue.add('booking-reminder', stalledOut, { attempts: 3 });
    // BullMQ's stalled check leaves this after the second stall: the job then fails
    // without running the processor.
    await producer.hset(queue.toKey(job.id ?? ''), 'defa', 'job stalled more than allowable limit');
    await queue.add('booking-reminder', lastAttempt, { attempts: 1 });
    await queue.add('booking-reminder', retryAhead, {
      attempts: 2,
      backoff: { type: 'fixed', delay: 60_000 },
    });

    // Sent, but the outcome cannot be saved: jsonb rejects the NUL in the audit row.
    const dispatch = vi.fn(() => Promise.resolve({ delivery: 'whatsapp\u0000' }));
    const worker = createBookingReminderWorker({
      connection,
      prefix,
      dispatcher: { dispatch },
      logger,
    });
    const failed = vi.fn();
    worker.worker.on('failed', failed);
    try {
      await vi.waitFor(
        () => {
          expect(failed).toHaveBeenCalledTimes(3);
        },
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      // Also waits until the claims are settled.
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await closeRedis(connection);
      await closeRedis(producer);
    }
    expect(dispatch).toHaveBeenCalledTimes(2);
    for (const payload of [stalledOut, lastAttempt]) {
      expect(await claimsOf(payload.bookingId)).toMatchObject([{ status: 'AMBIGUOUS' }]);
      expect(alertsFor(payload.bookingId)).toHaveLength(1);
    }
    expect(await claimsOf(retryAhead.bookingId)).toMatchObject([{ status: 'SENDING' }]);
    expect(alertsFor(retryAhead.bookingId)).toHaveLength(0);
  });
});

async function reviewFor(payload: ReminderJobPayload) {
  await inTenant((tx) =>
    tx.aiConfig.update({ where: { tenantId }, data: { reviewUrl: 'https://g.page/r/test' } }),
  );
  return {
    kind: 'review' as const,
    tenantId,
    bookingId: payload.bookingId,
    endAt: new Date(Date.parse(payload.startAt) + 1_800_000).toISOString(),
    correlationId: `c-${randomUUID()}`,
  };
}

describe('Engagement messages', () => {
  it('an unknown outcome keeps the claim, a provable rejection releases it', async () => {
    const chat = await newChat();
    const review = await reviewFor(await reminderFor(chat));
    const deps = { dispatcher: engagementDispatcher };
    const send = vi.spyOn(meta, 'sendTextMessage');
    send.mockRejectedValueOnce(rateLimited());
    await expect(processReviewJob(review, deps)).rejects.toThrow();
    send.mockRejectedValueOnce(timeout());
    expect(await processReviewJob(review, deps)).toEqual({ status: 'unconfirmed' });
    expect(await processReviewJob(review, deps)).toEqual({
      status: 'skipped',
      reason: 'already_sent',
    });
    expect(send).toHaveBeenCalledTimes(2);
    const actions = await inTenant((tx) =>
      tx.auditLog.findMany({
        where: { resourceId: review.bookingId, action: { startsWith: 'engagement.' } },
        orderBy: { createdAt: 'asc' },
        select: { action: true },
      }),
    );
    expect(actions.map((a) => a.action.split('.').at(-1))).toEqual([
      'claimed',
      'failed',
      'claimed',
      'unconfirmed',
    ]);
  });

  it('reports an unknown outcome even if saving it fails, and never sends again', async () => {
    const chat = await newChat();
    const review = await reviewFor(await reminderFor(chat));
    const onUnconfirmed = vi.fn();
    const dispatch = vi.fn((message: EngagementMessage) => {
      // An unknown tenant makes saving the outcome fail on the foreign key.
      message.tenantId = randomUUID();
      return Promise.resolve({ delivery: 'unconfirmed' });
    });
    const deps = { onUnconfirmed, dispatcher: { dispatch } };
    await expect(processReviewJob(review, deps)).rejects.toThrow();
    expect(await processReviewJob(review, deps)).toEqual({
      status: 'skipped',
      reason: 'already_sent',
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(onUnconfirmed).toHaveBeenCalledTimes(1);
  });
});

describe('Real-time events are down', () => {
  it('a failing Redis publish never fails or repeats a send Meta accepted', async () => {
    // Never connected and without an offline queue: every publish rejects at once.
    const redis = new Redis(REDIS_URL, { lazyConnect: true, enableOfflineQueue: false });
    const broken = createRedisInboxPublisher(redis, logger);
    const rejected = vi.spyOn(redis, 'publish').mockRejectedValue(new Error('redis is down'));
    vi.spyOn(publisher, 'publish').mockImplementation((...args) => broken.publish(...args));
    try {
      const chat = await newChat();
      const reminder = await reminderFor(chat);
      rejected.mockClear();
      expect(await processReminderJob(reminder, { dispatcher })).toEqual({ status: 'sent' });
      expect(rejected).toHaveBeenCalled();
      expect(await claimsOf(reminder.bookingId)).toMatchObject([{ status: 'SENT' }]);
      expect(sendsTo(chat)).toBe(1);

      rejected.mockClear();
      const request = { body: 'Still works', idempotencyKey: newKey() };
      await post(chat, request).expect(201);
      expect(rejected).toHaveBeenCalled();
      await post(chat, request).expect(200);
      expect(sendsTo(chat)).toBe(2);
    } finally {
      redis.disconnect();
    }
  });
});

describe('Agent replies', () => {
  it('Meta gives up well before a send counts as interrupted', () => {
    expect(META_HTTP_TIMEOUT_MS).toBeLessThan(SEND_STALE_MS / 2);
  });

  it('parallel requests with one key send once; a repeat returns the stored message', async () => {
    const chat = await newChat();
    const request = { body: 'On my way', idempotencyKey: newKey() };
    const responses = await Promise.all([1, 2, 3, 4].map(() => post(chat, request)));
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.every((s) => s === 201 || s === 200 || s === 409)).toBe(true);
    expect(sendsTo(chat)).toBe(1);

    const paused = (await conversation(chat.conversationId)).aiPausedUntil;
    // Also after the window closed, with surrounding spaces, and without a new pause.
    await inTenant((tx) =>
      tx.conversation.update({
        where: { id: chat.conversationId },
        data: { lastCustomerMessageAt: new Date(Date.now() - 25 * 3_600_000) },
      }),
    );
    const repeat = await post(chat, { ...request, body: '  On my way ' }).expect(200);
    const created = responses.find((r) => r.status === 201);
    expect(SendAgentMessageResponseSchema.parse(repeat.body).message).toEqual(
      SendAgentMessageResponseSchema.parse(created?.body).message,
    );
    expect(sendsTo(chat)).toBe(1);
    expect(await outgoing(chat.conversationId)).toHaveLength(1);
    expect((await conversation(chat.conversationId)).aiPausedUntil).toEqual(paused);
  });

  it('answers 409 while the first request is still sending', async () => {
    const chat = await newChat();
    const request = { body: 'One moment', idempotencyKey: newKey() };
    const send = meta.sendTextMessage.bind(meta);
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async (input) => {
      const second = await post(chat, request).expect(409);
      expect(ErrorResponseSchema.parse(second.body).error).toMatchObject({ code: 'CONFLICT' });
      return send(input);
    });
    await post(chat, request).expect(201);
    expect(sendsTo(chat)).toBe(1);
  });

  it('rejects a key reused for other text or by another person', async () => {
    const chat = await newChat();
    const request = { body: 'Yes', idempotencyKey: newKey() };
    await post(chat, request).expect(201);
    await post(chat, { ...request, body: 'No' }).expect(409);
    const colleague = await fixtures.addMemberAndLogin(app, tenantId, 'AGENT', 'colleague');
    await post(chat, request, colleague.agent).expect(409);
    expect(sendsTo(chat)).toBe(1);
  });

  it('validates the key and still works without one', async () => {
    const chat = await newChat();
    for (const idempotencyKey of ['short', 'has spaces in it', 'x'.repeat(129)]) {
      await post(chat, { body: 'Hi', idempotencyKey }).expect(400);
    }
    await post(chat, { body: 'Hi', idempotencyKey: 'x'.repeat(128) }).expect(201);
    await post(chat, { body: 'Hi' }).expect(201);
    await post(chat, { body: 'Hi' }).expect(201);
    expect(sendsTo(chat)).toBe(3);
  });

  it('after a provable rejection the same key sends', async () => {
    const chat = await newChat();
    const request = { body: 'Hello', idempotencyKey: newKey() };
    meta.failNextSendWith = rateLimited();
    await post(chat, request).expect(503);
    expect(await outgoing(chat.conversationId)).toEqual([]);
    meta.failNextSendWith = new MetaProviderError('outside_window', 'x', { metaCode: 131047 });
    await post(chat, request).expect(409);
    await post(chat, request).expect(201);
    expect(sendsTo(chat)).toBe(1);
  });

  it.each(UNKNOWN_OUTCOMES)('%s: stored as FAILED, alerted, never resent', async (_name, error) => {
    const chat = await newChat();
    const request = { body: 'sentinel private text', idempotencyKey: newKey() };
    const send = vi.spyOn(meta, 'sendTextMessage').mockRejectedValue(error());
    for (const status of [201, 200]) {
      const res = await post(chat, request).expect(status);
      expect(SendAgentMessageResponseSchema.parse(res.body).message.deliveryStatus).toBe('FAILED');
    }
    expect(send).toHaveBeenCalledTimes(1);
    const alerts = alertsFor(chat.conversationId);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).not.toContain(chat.customer);
    expect(alerts[0]).not.toContain(request.body);
  });

  it('a send whose outcome cannot be saved returns FAILED with an alert, never resent', async () => {
    const chat = await newChat();
    const request = { body: 'Are you there?', idempotencyKey: newKey() };
    const taken = await inTenant((tx) =>
      tx.message.findFirstOrThrow({ where: { externalMessageId: { not: null } } }),
    );
    // Meta accepts, but saving the outcome fails.
    const send = vi
      .spyOn(meta, 'sendTextMessage')
      .mockResolvedValue({ externalMessageId: taken.externalMessageId ?? '' });
    const first = SendAgentMessageResponseSchema.parse(
      (await post(chat, request).expect(201)).body,
    );
    expect(first.message).toMatchObject({ body: request.body, deliveryStatus: 'FAILED' });
    expect(first.conversation).toMatchObject({ id: chat.conversationId, mode: 'HUMAN' });
    const [alert, ...others] = alertsFor(chat.conversationId);
    expect(others).toEqual([]);
    expect(alert).toContain(first.message.id);
    for (const secret of [chat.customer, request.body, taken.externalMessageId]) {
      expect(alert).not.toContain(secret);
    }
    await post(chat, request).expect(409);
    const [stored] = await outgoing(chat.conversationId);
    expect(stored?.deliveryStatus).toBe('QUEUED');

    await age(stored?.id ?? '', SEND_STALE_MS + 1_000);
    const thread = InboxMessagePageSchema.parse(
      (await owner.agent.get(`/api/v1/inbox/conversations/${chat.conversationId}/messages`)).body,
    );
    expect(thread.items.find((m) => m.id === stored?.id)?.deliveryStatus).toBe('FAILED');

    await Promise.all([1, 2].map(() => post(chat, request).expect(200)));
    expect((await outgoing(chat.conversationId))[0]?.deliveryStatus).toBe('FAILED');
    expect(send).toHaveBeenCalledTimes(1);
    // One more, when the parallel repeats found the stale row; not one per request.
    expect(alertsFor(chat.conversationId)).toHaveLength(2);
  });

  it.each([
    ['success', null],
    ['timeout', timeout],
  ])('an echo that arrives before the %s counts as sent', async (_name, fail) => {
    const chat = await newChat('INSTAGRAM');
    const externalMessageId = `wamid.race-${randomUUID()}`;
    vi.spyOn(meta, 'sendTextMessage').mockImplementationOnce(async (input) => {
      await echo(chat, input.text, externalMessageId);
      if (fail !== null) throw fail();
      return { externalMessageId };
    });
    const res = await post(chat, { body: 'See you soon', idempotencyKey: newKey() }).expect(201);
    expect(SendAgentMessageResponseSchema.parse(res.body).message.deliveryStatus).toBe('SENT');
    expect(await outgoing(chat.conversationId)).toMatchObject([{ externalMessageId }]);
    expect(alertsFor(chat.conversationId)).toHaveLength(0);
  });

  it('on WhatsApp the same words are the owner’s own and pause the AI', async () => {
    const chat = await newChat();
    const payload = await reminderFor(chat);
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValueOnce(timeout());
    await processReminderJob(payload, { dispatcher });
    const [reminder] = await outgoing(chat.conversationId);
    expect((await echo(chat, reminder?.body ?? '')).status).toBe('handoff');
    expect(await outgoing(chat.conversationId)).toMatchObject([
      { senderType: 'AI', deliveryStatus: 'FAILED', externalMessageId: null },
      { senderType: 'AGENT', deliveryStatus: 'SENT' },
    ]);
    expect((await conversation(chat.conversationId)).mode).toBe('HUMAN');
  });

  it('identical messages: running sends are matched oldest first, then the newest unknown', async () => {
    const chat = await newChat('INSTAGRAM');
    const create = (deliveryStatus: 'QUEUED' | 'FAILED', secondsAgo: number) =>
      inTenant((tx) =>
        tx.message.create({
          data: {
            tenantId,
            conversationId: chat.conversationId,
            senderType: 'AGENT',
            body: 'Yes',
            deliveryStatus,
            createdAt: new Date(Date.now() - secondsAgo * 1_000),
          },
          select: { id: true },
        }),
      );
    // Left open by a crash: it must not take the echo of a send that did run.
    const interrupted = await create('QUEUED', SEND_STALE_MS / 1_000 + 60);
    const failedOld = await create('FAILED', 50);
    const failedNew = await create('FAILED', 40);
    const openOld = await create('QUEUED', 20);
    const openNew = await create('QUEUED', 10);
    for (const { id } of [openOld, openNew, failedNew, failedOld, interrupted]) {
      const externalMessageId = `mid.${randomUUID()}`;
      expect((await echo(chat, 'Yes', externalMessageId)).status).toBe('skipped');
      const healed = (await outgoing(chat.conversationId)).find((m) => m.id === id);
      expect(healed).toMatchObject({ deliveryStatus: 'SENT', externalMessageId });
    }
    expect((await echo(chat, 'Yes')).status).toBe('handoff');
  });

  it('a late echo heals an unknown outcome and never moves the chat back in time', async () => {
    const chat = await newChat('INSTAGRAM');
    vi.spyOn(meta, 'sendTextMessage').mockRejectedValueOnce(timeout());
    await post(chat, { body: 'Late echo', idempotencyKey: newKey() }).expect(201);
    const later = new Date(Date.now() + 60_000);
    await inTenant((tx) =>
      tx.conversation.update({
        where: { id: chat.conversationId },
        data: { lastMessageAt: later },
      }),
    );
    expect((await echo(chat, 'Late echo')).status).toBe('skipped');
    expect(await outgoing(chat.conversationId)).toMatchObject([{ deliveryStatus: 'SENT' }]);
    expect((await conversation(chat.conversationId)).lastMessageAt).toEqual(later);
    // Nothing unrecorded is left, so the same words again are the owner's own.
    expect((await echo(chat, 'Late echo')).status).toBe('handoff');
  });

  it('keys are independent per conversation and workspace', async () => {
    const [one, two] = [await newChat(), await newChat()];
    const request = { body: 'Hello', idempotencyKey: newKey() };
    await post(one, request).expect(201);
    await post(two, request).expect(201);
    expect([sendsTo(one), sendsTo(two)]).toEqual([1, 1]);

    const other = await fixtures.registerOwner(app, 'idempotency-other');
    // 404 before the key is looked up: nothing tells B that the key exists.
    await post(one, request, other.agent).expect(404);
    await post(one, { ...request, body: 'Other' }, other.agent).expect(404);
  });
});
