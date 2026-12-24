import { randomUUID } from 'node:crypto';
import { prisma, withTenantContext } from '@stratosfera/db';
import {
  ChannelsResponseSchema,
  type DebounceJobPayload,
  ErrorResponseSchema,
  InboxConversationPageSchema,
  InboxConversationSchema,
  InboxMessagePageSchema,
  InboxSummarySchema,
  META_INBOUND_QUEUE,
  type MetaInboundJobPayload,
  SendAgentMessageResponseSchema,
  SimulateMetaResponseSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createBookingDomain } from '../composition';
import { createLogger } from '../lib/logger';
import { DEFAULT_RATE_LIMITS, createRedisRateLimiter } from '../lib/rate-limiter';
import { closeRedis, createBullConnection, createQueuedRedisClient } from '../lib/redis';
import { createMediaPreprocessor } from '../modules/ai/media-preprocessor';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { MockMediaProvider } from '../modules/ai/mock-media-provider';
import { MockLlmProvider } from '../modules/ai/mock-provider';
import { createReminderDispatcher } from '../modules/bookings/reminder-worker';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { demoCustomer } from '../modules/channels/meta-simulator';
import { createAiTurnEngine } from '../modules/conversation/ai-turn-engine';
import { createRecordingInboxPublisher } from '../modules/inbox/inbox-events';
import { createAiReplyScheduler, type AiReplyScheduler } from '../modules/meta/ai-reply-queue';
import {
  createDebouncedReplyProcessor,
  createDebouncedReplyWorker,
} from '../modules/meta/debounce-worker';
import {
  createMemoryDebounceStore,
  createRedisDebounceStore,
} from '../modules/meta/debounce-store';
import { createMetaInboundQueue } from '../modules/meta/meta-inbound-queue';
import {
  createMetaInboundProcessor,
  createMetaInboundWorker,
} from '../modules/meta/meta-inbound-worker';
import { createMetaOutbound } from '../modules/meta/meta-outbound';
import { MetaProviderError } from '../modules/meta/meta-provider';
import { signMetaPayload } from '../modules/meta/meta-signature';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  TEST_META_SECRETS,
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createMemoryRateLimiter,
  createRecordingEngagementScheduler,
  createRecordingMetaInboundQueue,
  createRecordingReminderScheduler,
  createRecordingWebhookScheduler,
  createTestStorage,
} from './helpers/test-app';

const logger = createLogger({ level: 'silent' });
const now = () => new Date();

// Shared seams: the app and the worker processors see the same mocks.
const meta = new MockMetaProvider({ instance: 'it' });
const inboundQueue = createRecordingMetaInboundQueue();
const debounce = createMemoryDebounceStore();
const publisher = createRecordingInboxPublisher();
const engagement = createRecordingEngagementScheduler();
const storage = createTestStorage();
const mail = new MockEmailProvider();

const app = buildTestApp({
  metaProvider: meta,
  metaInboundQueue: inboundQueue,
  debounceStore: debounce,
  inboxPublisher: publisher,
  engagementScheduler: engagement,
  objectStorage: storage,
  emailProvider: mail,
});
const fixtures = new TestFixtures();

const scheduled: { payload: DebounceJobPayload; delayMs: number }[] = [];
const aiReplies: AiReplyScheduler = {
  schedule(payload, delayMs) {
    scheduled.push({ payload, delayMs });
    return Promise.resolve();
  },
  close: () => Promise.resolve(),
};

const domain = createBookingDomain({
  calendarProvider: new MockCalendarProvider(),
  cipher: TEST_TOKEN_CIPHER,
  reminders: createRecordingReminderScheduler(),
  engagement,
  outboundWebhooks: createRecordingWebhookScheduler(),
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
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

const inbound = createMetaInboundProcessor({
  metaProvider: meta,
  cipher: TEST_TOKEN_CIPHER,
  storage,
  debounce,
  aiReplies,
  senderRateLimit: {
    limiter: createMemoryRateLimiter(),
    rule: DEFAULT_RATE_LIMITS.metaInboundSender,
  },
  engagement,
  publisher,
  logger,
  now,
});

const replies = createDebouncedReplyProcessor({
  engine,
  calendarService: domain.calendarService,
  debounce,
  metaProvider: meta,
  cipher: TEST_TOKEN_CIPHER,
  storage,
  publisher,
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
  logger,
  now,
});

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;
let other: Owner;
let waAccountId: string;

/** Runs every pending inbound job through the real processor (in order). */
async function drainInbound(): Promise<void> {
  while (inboundQueue.payloads.length > 0) {
    const payload = inboundQueue.payloads.shift();
    if (payload !== undefined) await inbound.process(payload);
  }
}

/** Runs every scheduled debounce job (older generations are superseded). */
async function drainReplies() {
  const outcomes = [];
  while (scheduled.length > 0) {
    const job = scheduled.shift();
    if (job !== undefined) outcomes.push(await replies.process(job.payload));
  }
  return outcomes;
}

async function simulate(agent: Owner['agent'], body: Record<string, unknown>) {
  const res = await agent.post('/api/v1/channels/meta/simulate').send(body);
  expect(res.status).toBe(202);
  return SimulateMetaResponseSchema.parse(res.body);
}

async function conversationFor(tenantId: string, slot: number) {
  return withTenantContext(tenantId, (tx) =>
    tx.conversation.findFirstOrThrow({
      where: { isSandbox: false, contact: { externalUserId: demoCustomer(slot).waId } },
      select: { id: true, mode: true, handoffReason: true, unreadCount: true, contactId: true },
    }),
  );
}

async function messagesOf(tenantId: string, conversationId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.message.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { senderType: true, body: true, deliveryStatus: true, externalMessageId: true },
    }),
  );
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'meta-a');
  other = await fixtures.registerOwner(app, 'meta-b');
  await owner.agent
    .post('/api/v1/services')
    .send({ name: 'Gel manicure', durationMinutes: 60, priceMinor: 10_000, currency: 'AMD' })
    .expect(201);
  // Debounce 1s for tenant A (the processors are driven directly anyway).
  await owner.agent.patch('/api/v1/ai-config').send({ messageDebounceSeconds: 1 }).expect(200);
  const connected = await owner.agent
    .post('/api/v1/channels/meta/whatsapp/connect')
    .send({ method: 'mock', coexistence: true });
  expect(connected.status).toBe(200);
  waAccountId = z.object({ externalAccountId: z.string() }).parse(connected.body).externalAccountId;
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(() => {
  inboundQueue.payloads.length = 0;
  scheduled.length = 0;
});

describe('Channels', () => {
  it('lists the connected WhatsApp channel with an encrypted token at rest', async () => {
    const res = await owner.agent.get('/api/v1/channels').expect(200);
    const body = ChannelsResponseSchema.parse(res.body);
    expect(body.metaMode).toBe('mock');
    const wa = body.items.find((i) => i.type === 'WHATSAPP');
    expect(wa).toMatchObject({
      connected: true,
      coexistenceEnabled: true,
      externalAccountId: waAccountId,
    });
    expect(body.items.find((i) => i.type === 'INSTAGRAM')?.connected).toBe(false);
    const row = await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.channelConnection.findFirstOrThrow({
        where: { type: 'WHATSAPP', externalAccountId: waAccountId },
        select: { encryptedCredentials: true },
      }),
    );
    expect(row.encryptedCredentials).not.toBeNull();
    expect(row.encryptedCredentials).not.toContain('mock-wa-token');
  });

  it('forbids AGENT members from connecting or disconnecting channels', async () => {
    const agentMember = await fixtures.addMemberAndLogin(
      app,
      owner.me.tenant.id,
      'AGENT',
      'meta-agent',
    );
    await agentMember.agent
      .post('/api/v1/channels/meta/whatsapp/connect')
      .send({ method: 'mock', coexistence: false })
      .expect(403);
    await agentMember.agent.post('/api/v1/channels/WHATSAPP/disconnect').expect(403);
    await agentMember.agent
      .post('/api/v1/channels/meta/simulate')
      .send({ scenario: 'whatsapp_message', customer: 1 })
      .expect(403);
  });

  it('reactivates the same tenant’s disconnected account and returns 409 for another tenant’s account', async () => {
    // Tenant B connects a manual account, disconnects, reconnects → same row reactivated.
    const numericId = () =>
      String(Date.now()) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
    const accountId = numericId();
    const manual = {
      method: 'manual',
      accessToken: 'EAAG-manual-token-0000000001',
      wabaId: numericId(),
      phoneNumberId: accountId,
      coexistence: false,
    };
    await other.agent.post('/api/v1/channels/meta/whatsapp/connect').send(manual).expect(200);
    await other.agent.post('/api/v1/channels/WHATSAPP/disconnect').expect(204);
    await other.agent
      .post('/api/v1/channels/meta/whatsapp/connect')
      .send({ ...manual, accessToken: 'EAAG-manual-token-0000000002' })
      .expect(200);
    const rows = await withTenantContext(other.me.tenant.id, (tx) =>
      tx.channelConnection.findMany({ where: { type: 'WHATSAPP', externalAccountId: accountId } }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('CONNECTED');

    // Tenant A cannot claim tenant B's account.
    const conflict = await owner.agent
      .post('/api/v1/channels/meta/whatsapp/connect')
      .send({ ...manual, accessToken: 'EAAG-steal-token-000000000003' });
    expect(conflict.status).toBe(409);
    expect(ErrorResponseSchema.parse(conflict.body).error.code).toBe('CONFLICT');
    expect(JSON.stringify(conflict.body)).not.toMatch(/prisma|P2002|unique/iu);

    // Tenant A's own WhatsApp connection is untouched (the TX rolled back).
    const list = ChannelsResponseSchema.parse((await owner.agent.get('/api/v1/channels')).body);
    expect(list.items.find((i) => i.type === 'WHATSAPP')?.externalAccountId).toBe(waAccountId);

    // Clean up so tenant B has no live WhatsApp for later tests.
    await other.agent.post('/api/v1/channels/WHATSAPP/disconnect').expect(204);
  });
});

describe('Meta webhook → tenant routing', () => {
  it('routes a signed real-shaped webhook to the owning tenant and dedupes redeliveries', async () => {
    const msgId = `wamid.it-${randomUUID()}`;
    const customer = demoCustomer(7);
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '1', phone_number_id: waAccountId },
                contacts: [{ profile: { name: customer.name }, wa_id: customer.waId }],
                messages: [
                  {
                    from: customer.waId,
                    id: msgId,
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Barev' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    for (let i = 0; i < 2; i += 1) {
      await request(app)
        .post('/api/v1/webhooks/meta')
        .set('content-type', 'application/json')
        .set('x-hub-signature-256', signMetaPayload(payload, TEST_META_SECRETS.appSecret))
        .send(payload)
        .expect(200);
    }
    expect(inboundQueue.payloads).toHaveLength(2);
    const outcomes = [];
    for (const job of [...inboundQueue.payloads]) outcomes.push(await inbound.process(job));
    inboundQueue.payloads.length = 0;
    expect(outcomes.map((o) => o.status)).toEqual(['stored', 'skipped']);

    const conv = await conversationFor(owner.me.tenant.id, 7);
    const rows = await messagesOf(owner.me.tenant.id, conv.id);
    expect(rows.filter((r) => r.externalMessageId === msgId)).toHaveLength(1);
    // Tenant B sees nothing.
    const leaked = await withTenantContext(other.me.tenant.id, (tx) =>
      tx.message.count({ where: { externalMessageId: msgId } }),
    );
    expect(leaked).toBe(0);
  });

  it('skips events for an unknown account', async () => {
    const outcome = await inbound.process({
      correlationId: 'c-unknown',
      event: {
        kind: 'customer_message',
        channelType: 'WHATSAPP',
        accountId: `pn-unknown-${randomUUID()}`,
        externalMessageId: `wamid.${randomUUID()}`,
        timestamp: new Date().toISOString(),
        from: '37499000000',
        profileName: null,
        contentType: 'TEXT',
        text: 'hi',
        media: null,
      },
    } satisfies MetaInboundJobPayload);
    expect(outcome).toEqual({ status: 'skipped', reason: 'unknown_account' });
  });
});

describe('Debounced AI replies', () => {
  it('answers a 3-message burst with exactly one AI reply sent through Meta', async () => {
    const sentBefore = meta.sentMessages.length;
    await simulate(owner.agent, { scenario: 'whatsapp_burst', customer: 1 });
    await drainInbound();
    expect(scheduled).toHaveLength(3);
    expect(scheduled.every((s) => s.delayMs === 1000)).toBe(true);

    const outcomes = await drainReplies();
    expect(outcomes.map((o) => o.status)).toEqual(['superseded', 'superseded', 'sent']);
    expect(outcomes[2]).toMatchObject({ batched: 3 });

    const newSends = meta.sentMessages.slice(sentBefore);
    expect(newSends).toHaveLength(1);
    expect(newSends[0]).toMatchObject({ kind: 'text', recipientId: demoCustomer(1).waId });

    const conv = await conversationFor(owner.me.tenant.id, 1);
    const rows = await messagesOf(owner.me.tenant.id, conv.id);
    expect(rows.filter((r) => r.senderType === 'CUSTOMER')).toHaveLength(3);
    const ai = rows.filter((r) => r.senderType === 'AI');
    expect(ai).toHaveLength(1);
    expect(ai[0]).toMatchObject({
      deliveryStatus: 'SENT',
      externalMessageId: newSends[0]?.externalMessageId,
    });
    expect(conv.unreadCount).toBe(3);
    expect(
      publisher.events.some((e) => e.type === 'message.created' && e.conversationId === conv.id),
    ).toBe(true);
  });

  it('keeps a burst in arrival order even when jobs finish out of order', async () => {
    await simulate(owner.agent, { scenario: 'whatsapp_burst', customer: 6 });
    expect(inboundQueue.payloads.every((p) => p.receivedAt !== undefined)).toBe(true);
    // Concurrent workers: the last delivery commits first.
    const jobs = inboundQueue.payloads.splice(0).reverse();
    for (const job of jobs) await inbound.process(job);
    const conv = await conversationFor(owner.me.tenant.id, 6);
    const customer = (await messagesOf(owner.me.tenant.id, conv.id)).filter(
      (r) => r.senderType === 'CUSTOMER',
    );
    expect(customer.map((r) => r.body)).toEqual([
      'Barev 👋',
      'uzum ei grancvel vaxy',
      'inchqan e manikyury?',
    ]);
    scheduled.length = 0;
  });

  it('retries a failed send with the same inflight ids, without a second LLM turn', async () => {
    await simulate(owner.agent, {
      scenario: 'whatsapp_message',
      customer: 2,
      text: 'Inchqan e manikyury?',
    });
    await drainInbound();
    const job = scheduled.shift();
    if (job === undefined) throw new Error('expected a scheduled reply');

    meta.failNextSendWith = new MetaProviderError('http', 'Meta Graph whatsapp send failed', {
      httpStatus: 503,
    });
    await expect(replies.process(job.payload, { finalAttempt: false })).rejects.toBeInstanceOf(
      MetaProviderError,
    );
    expect(
      debounce.inflight(owner.me.tenant.id, job.payload.conversationId, job.payload.generation),
    ).toHaveLength(1);
    const conv = await conversationFor(owner.me.tenant.id, 2);
    expect(
      (await messagesOf(owner.me.tenant.id, conv.id)).filter((r) => r.senderType === 'AI'),
    ).toEqual([expect.objectContaining({ deliveryStatus: 'FAILED', externalMessageId: null })]);

    const retry = await replies.process(job.payload, { finalAttempt: true });
    expect(retry).toMatchObject({ status: 'sent', resumed: true });
    const ai = (await messagesOf(owner.me.tenant.id, conv.id)).filter((r) => r.senderType === 'AI');
    expect(ai).toHaveLength(1);
    expect(ai[0]?.deliveryStatus).toBe('SENT');
    expect(
      debounce.inflight(owner.me.tenant.id, job.payload.conversationId, job.payload.generation),
    ).toEqual([]);
    // A redelivered job after success is a no-op.
    expect(await replies.process(job.payload)).toEqual({ status: 'empty' });
  });

  it('hands off to a human when the customer asks for a manager (AI escalation + manager email)', async () => {
    const mailBefore = mail.deliveries.length;
    await simulate(owner.agent, {
      scenario: 'whatsapp_message',
      customer: 3,
      text: 'I want to talk to a manager',
    });
    await drainInbound();
    const outcomes = await drainReplies();
    expect(outcomes.at(-1)).toMatchObject({ status: 'sent', handoff: true });
    const conv = await conversationFor(owner.me.tenant.id, 3);
    expect(conv).toMatchObject({ mode: 'HUMAN', handoffReason: 'ai_escalation' });
    const alerts = mail.deliveries.slice(mailBefore);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.text).toContain(`/inbox?conversation=${conv.id}`);
    expect(alerts[0]?.text).not.toContain(demoCustomer(3).waId);

    // Next customer message: stored, no AI reply scheduled.
    await simulate(owner.agent, { scenario: 'whatsapp_message', customer: 3, text: 'hello?' });
    await drainInbound();
    expect(scheduled).toHaveLength(0);
  });
});

describe('Per-sender anti-spam (Meta inbound)', () => {
  it('stores messages over the sender budget without an AI turn, and never logs PII', async () => {
    const tenantId = owner.me.tenant.id;
    const spamLogger = createLogger({ level: 'silent' });
    const warn = vi.spyOn(spamLogger, 'warn');
    const limited = createMetaInboundProcessor({
      metaProvider: meta,
      cipher: TEST_TOKEN_CIPHER,
      storage,
      debounce,
      aiReplies,
      senderRateLimit: { limiter: createMemoryRateLimiter(), rule: { limit: 2, windowSec: 600 } },
      engagement,
      publisher,
      logger: spamLogger,
      now,
    });
    const conv = await conversationFor(tenantId, 1);
    const customerBefore = (await messagesOf(tenantId, conv.id)).filter(
      (r) => r.senderType === 'CUSTOMER',
    ).length;

    await simulate(owner.agent, { scenario: 'whatsapp_burst', customer: 1 });
    const jobs = inboundQueue.payloads.splice(0);
    expect(jobs).toHaveLength(3);
    const outcomes = [];
    for (const job of jobs) outcomes.push(await limited.process(job));
    expect(outcomes.map((o) => o.status)).toEqual(['stored', 'stored', 'rate_limited']);
    // Only the two allowed messages reach the debounce → AI pipeline.
    expect(scheduled).toHaveLength(2);

    // A Meta redelivery is deduped before the limiter: no extra hit, no new row.
    const last = jobs[2];
    if (last === undefined) throw new Error('expected a third job');
    expect(await limited.process(last)).toEqual({ status: 'skipped', reason: 'duplicate' });

    // Every message (the dropped one included) stays visible in the Inbox.
    const customerAfter = (await messagesOf(tenantId, conv.id)).filter(
      (r) => r.senderType === 'CUSTOMER',
    ).length;
    expect(customerAfter - customerBefore).toBe(3);

    // One structured warning with ids and counts only: no phone number, no message text.
    expect(warn).toHaveBeenCalledTimes(1);
    const [fields, message] = warn.mock.calls[0] ?? [];
    expect(message).toBe('meta sender rate limit exceeded; AI reply skipped');
    expect(fields).toMatchObject({
      tenantId,
      channel: 'WHATSAPP',
      conversationId: conv.id,
      correlationId: last.correlationId,
      count: 3,
      limit: 2,
      windowSec: 600,
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(demoCustomer(1).waId);
    for (const job of jobs) {
      expect(job.event.text).not.toBe('');
      expect(logged).not.toContain(job.event.text);
    }

    // The allowed burst still gets exactly one batched AI reply.
    const replyOutcomes = await drainReplies();
    expect(replyOutcomes.at(-1)).toMatchObject({ status: 'sent', batched: 2 });
  });
});

describe('Safe Lead-Capture Mode (live channel, no connected calendar)', () => {
  it('never books a live slot: tools exclude booking and the prompt enforces lead capture + handoff', async () => {
    const tenantId = owner.me.tenant.id;
    expect(await domain.calendarService.getActiveConnection(tenantId)).toBeNull();
    await owner.agent
      .post('/api/v1/services')
      .send({ name: 'Lead haircut', durationMinutes: 60, priceMinor: 10_000, currency: 'AMD' })
      .expect(201);
    const bookingsBefore = await withTenantContext(tenantId, (tx) =>
      tx.booking.count({ where: { tenantId } }),
    );
    const spy = vi.spyOn(llm, 'generateReply');
    try {
      await simulate(owner.agent, {
        scenario: 'whatsapp_message',
        customer: 8,
        text: 'Hi, I want to book a Lead haircut tomorrow at 15:00, my name is Anna',
      });
      await drainInbound();
      const outcomes = await drainReplies();
      expect(outcomes.at(-1)).toMatchObject({ status: 'sent' });

      const input = spy.mock.calls.at(-1)?.[0];
      expect(input).toBeDefined();
      const toolNames = input?.tools?.definitions.map((d) => d.name) ?? [];
      expect(toolNames).toContain('request_human_handoff');
      expect(toolNames).toContain('cancel_appointment');
      expect(toolNames).not.toContain('check_availability');
      expect(toolNames).not.toContain('book_appointment');
      expect(toolNames).not.toContain('reschedule_appointment');
      expect(input?.systemPrompt).toContain('BOOKING — SAFE LEAD CAPTURE');
      expect(input?.systemPrompt).toMatch(/NEVER confirm, promise or imply/);
      expect(input?.systemPrompt).toContain(
        'or (4) to submit a collected booking lead as described in BOOKING — SAFE LEAD CAPTURE',
      );
      // A hallucinated booking call is refused by the live toolset itself.
      const refused = await input?.tools?.execute('book_appointment', {});
      expect(refused).toMatchObject({ ok: false, code: 'LEAD_CAPTURE_MODE' });
    } finally {
      spy.mockRestore();
    }
    const bookingsAfter = await withTenantContext(tenantId, (tx) =>
      tx.booking.count({ where: { tenantId } }),
    );
    expect(bookingsAfter).toBe(bookingsBefore);
  });
});

describe('Coexistence echoes', () => {
  it('ignores Meta echoes of our own sends', async () => {
    const sent = meta.sentMessages.at(-1);
    if (sent === undefined) throw new Error('expected a previous send');
    const outcome = await inbound.process({
      correlationId: 'c-own-echo',
      event: {
        kind: 'echo',
        channelType: 'WHATSAPP',
        accountId: waAccountId,
        externalMessageId: sent.externalMessageId,
        timestamp: new Date().toISOString(),
        recipientId: sent.recipientId,
        contentType: 'TEXT',
        text: sent.text ?? '',
      },
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'own_echo' });
  });

  it('a phone reply flips an AI conversation to HUMAN and cancels pending AI work', async () => {
    await simulate(owner.agent, { scenario: 'whatsapp_message', customer: 4, text: 'Barev' });
    await drainInbound();
    expect(scheduled).toHaveLength(1);
    await simulate(owner.agent, { scenario: 'coexistence_echo', customer: 4 });
    await drainInbound();
    const conv = await conversationFor(owner.me.tenant.id, 4);
    expect(conv).toMatchObject({
      mode: 'HUMAN',
      handoffReason: 'coexistence_phone_reply',
      unreadCount: 0,
    });
    expect(engagement.cancelledFollowUps).toContain(conv.id);
    // The pending debounce job was superseded by the takeover.
    expect((await drainReplies()).map((o) => o.status)).toEqual(['superseded']);
    const agentRows = (await messagesOf(owner.me.tenant.id, conv.id)).filter(
      (r) => r.senderType === 'AGENT',
    );
    expect(agentRows).toHaveLength(1);
    // A later customer message gets no AI reply.
    await simulate(owner.agent, { scenario: 'whatsapp_message', customer: 4, text: 'thanks' });
    await drainInbound();
    expect(scheduled).toHaveLength(0);
  });

  it('an echo re-links an existing conversation to the (re)connected channel connection', async () => {
    await simulate(owner.agent, { scenario: 'whatsapp_message', customer: 7, text: 'Barev' });
    await drainInbound();
    const conv = await conversationFor(owner.me.tenant.id, 7);
    const connection = await withTenantContext(owner.me.tenant.id, async (tx) => {
      // Simulate a conversation left pointing at no / an old connection.
      await tx.conversation.update({ where: { id: conv.id }, data: { channelConnectionId: null } });
      return tx.channelConnection.findFirstOrThrow({
        where: { type: 'WHATSAPP', externalAccountId: waAccountId },
        select: { id: true },
      });
    });
    await simulate(owner.agent, { scenario: 'coexistence_echo', customer: 7 });
    await drainInbound();
    const relinked = await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.conversation.findUniqueOrThrow({
        where: { id: conv.id },
        select: { channelConnectionId: true, mode: true },
      }),
    );
    expect(relinked).toEqual({ channelConnectionId: connection.id, mode: 'HUMAN' });
  });

  it('an echo to a brand-new contact creates a HUMAN conversation', async () => {
    await simulate(owner.agent, {
      scenario: 'coexistence_echo',
      customer: 9,
      text: 'Hi, this is the owner',
    });
    await drainInbound();
    const conv = await conversationFor(owner.me.tenant.id, 9);
    expect(conv).toMatchObject({ mode: 'HUMAN', handoffReason: 'coexistence_phone_reply' });
    const rows = await messagesOf(owner.me.tenant.id, conv.id);
    expect(rows).toEqual([
      expect.objectContaining({ senderType: 'AGENT', body: 'Hi, this is the owner' }),
    ]);
  });
});

describe('Live Inbox API', () => {
  it('lists conversations with filters, previews and the summary badge', async () => {
    const list = InboxConversationPageSchema.parse(
      (await owner.agent.get('/api/v1/inbox/conversations').expect(200)).body,
    );
    expect(list.items.length).toBeGreaterThanOrEqual(5);
    expect(list.items.every((c) => c.channelType === 'WHATSAPP')).toBe(true);
    const human = InboxConversationPageSchema.parse(
      (await owner.agent.get('/api/v1/inbox/conversations').query({ mode: 'HUMAN' }).expect(200))
        .body,
    );
    expect(human.items.every((c) => c.mode === 'HUMAN')).toBe(true);
    const page = InboxConversationPageSchema.parse(
      (await owner.agent.get('/api/v1/inbox/conversations').query({ limit: 2 }).expect(200)).body,
    );
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    const next = InboxConversationPageSchema.parse(
      (
        await owner.agent
          .get('/api/v1/inbox/conversations')
          .query({ limit: 2, cursor: page.nextCursor })
          .expect(200)
      ).body,
    );
    expect(next.items.map((c) => c.id)).not.toContain(page.items[0]?.id);
    const summary = InboxSummarySchema.parse(
      (await owner.agent.get('/api/v1/inbox/summary').expect(200)).body,
    );
    expect(summary.unreadTotal).toBeGreaterThan(0);
    expect(summary.needsHuman).toBeGreaterThanOrEqual(1);
    // The sandbox never shows up in the Inbox.
    await owner.agent.post('/api/v1/sandbox/conversations').expect(201);
    const all = InboxConversationPageSchema.parse(
      (await owner.agent.get('/api/v1/inbox/conversations').query({ limit: 50 })).body,
    );
    const sandboxIds = await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.conversation.findMany({ where: { isSandbox: true }, select: { id: true } }),
    );
    expect(all.items.map((c) => c.id)).not.toEqual(
      expect.arrayContaining(sandboxIds.map((s) => s.id)),
    );
  });

  it('opening a thread marks it read; agent reply takes over and is delivered', async () => {
    const conv = await conversationFor(owner.me.tenant.id, 1);
    const messages = InboxMessagePageSchema.parse(
      (await owner.agent.get(`/api/v1/inbox/conversations/${conv.id}/messages`).expect(200)).body,
    );
    expect(messages.items[0]?.senderType).toBe('AI');
    expect((await conversationFor(owner.me.tenant.id, 1)).unreadCount).toBe(0);

    const sentBefore = meta.sentMessages.length;
    const res = await owner.agent
      .post(`/api/v1/inbox/conversations/${conv.id}/messages`)
      .send({ body: 'Hi, Anna here from the salon 👋' })
      .expect(201);
    const body = SendAgentMessageResponseSchema.parse(res.body);
    // A reply starts the timed auto-pause (default 30 min), not a permanent takeover.
    expect(body.conversation).toMatchObject({
      mode: 'HUMAN',
      handoffReason: 'human_reply_pause',
      pauseKind: 'timed',
    });
    const until = Date.parse(body.conversation.aiPausedUntil ?? '');
    expect(until - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(until - Date.now()).toBeLessThanOrEqual(30 * 60_000);
    expect(body.message).toMatchObject({ senderType: 'AGENT', deliveryStatus: 'SENT' });
    expect(body.message.senderName).toContain('Owner');
    expect(meta.sentMessages.slice(sentBefore)).toEqual([
      expect.objectContaining({
        kind: 'text',
        text: 'Hi, Anna here from the salon 👋',
        recipientId: demoCustomer(1).waId,
      }),
    ]);

    const back = await owner.agent
      .patch(`/api/v1/inbox/conversations/${conv.id}/mode`)
      .send({ mode: 'AI' })
      .expect(200);
    expect(InboxConversationSchema.parse(back.body)).toMatchObject({
      mode: 'AI',
      handoffReason: null,
      aiPausedUntil: null,
      pauseKind: null,
    });
  });

  it('rejects freeform replies outside the 24h window with 409', async () => {
    const conv = await conversationFor(owner.me.tenant.id, 2);
    await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.conversation.update({
        where: { id: conv.id },
        data: { lastCustomerMessageAt: new Date(Date.now() - 25 * 3_600_000) },
      }),
    );
    const res = await owner.agent
      .post(`/api/v1/inbox/conversations/${conv.id}/messages`)
      .send({ body: 'Are you still there?' });
    expect(res.status).toBe(409);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('CONFLICT');
  });

  it('isolates tenants: B gets 404 on A’s conversation, messages, mode, send and media', async () => {
    const conv = await conversationFor(owner.me.tenant.id, 1);
    const base = `/api/v1/inbox/conversations/${conv.id}`;
    await other.agent.get(base).expect(404);
    await other.agent.get(`${base}/messages`).expect(404);
    await other.agent.patch(`${base}/mode`).send({ mode: 'HUMAN' }).expect(404);
    await other.agent.post(`${base}/messages`).send({ body: 'hijack' }).expect(404);
    await other.agent.get(`/api/v1/inbox/media/${randomUUID()}`).expect(404);
    const leaked = InboxConversationPageSchema.parse(
      (await other.agent.get('/api/v1/inbox/conversations')).body,
    );
    expect(leaked.items).toEqual([]);
    expect((await conversationFor(owner.me.tenant.id, 1)).mode).toBe('AI');
  });

  it('validates input and requires authentication', async () => {
    await request(app).get('/api/v1/inbox/conversations').expect(401);
    await request(app).get('/api/v1/inbox/stream').expect(401);
    const conv = await conversationFor(owner.me.tenant.id, 1);
    await owner.agent
      .post(`/api/v1/inbox/conversations/${conv.id}/messages`)
      .send({ body: '' })
      .expect(400);
    await owner.agent
      .patch(`/api/v1/inbox/conversations/${conv.id}/mode`)
      .send({ mode: 'ROBOT' })
      .expect(400);
    await owner.agent.get('/api/v1/inbox/conversations').query({ limit: 500 }).expect(400);
  });
});

describe('Outbound reminders via Meta', () => {
  it('uses a WhatsApp template outside the 24h window and freeform inside it', async () => {
    const conv = await conversationFor(owner.me.tenant.id, 4);
    const dispatcher = createReminderDispatcher({
      logger,
      emailProvider: mail,
      meta: createMetaOutbound({
        metaProvider: meta,
        cipher: TEST_TOKEN_CIPHER,
        publisher,
        templates: { reminder: 'appointment_reminder', review: 'review_request' },
        logger,
      }),
    });
    const message = {
      tenantId: owner.me.tenant.id,
      bookingId: randomUUID(),
      kind: '24h' as const,
      startAt: new Date(Date.now() + 24 * 3_600_000),
      contactId: conv.contactId,
      channelType: 'WHATSAPP',
      email: null,
      locale: 'hy' as const,
      businessName: 'Aura',
      serviceName: 'Gel manicure',
      businessAddress: null,
      timezone: 'Asia/Yerevan',
      correlationId: 'c-reminder',
    };
    await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.conversation.update({
        where: { id: conv.id },
        data: { lastCustomerMessageAt: new Date(Date.now() - 30 * 3_600_000) },
      }),
    );
    const before = meta.sentMessages.length;
    await dispatcher.dispatch(message);
    expect(meta.sentMessages.slice(before)).toEqual([
      expect.objectContaining({
        kind: 'template',
        templateName: 'appointment_reminder',
        languageCode: 'hy',
        bodyParams: expect.arrayContaining(['Aura', 'Gel manicure']) as unknown,
      }),
    ]);
    await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.conversation.update({
        where: { id: conv.id },
        data: { lastCustomerMessageAt: new Date() },
      }),
    );
    await dispatcher.dispatch(message);
    expect(meta.sentMessages.at(-1)?.kind).toBe('text');
    const stored = await messagesOf(owner.me.tenant.id, conv.id);
    expect(
      stored.filter((r) => r.senderType === 'AI' && r.externalMessageId !== null).length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe('BullMQ end-to-end (real Redis queues)', () => {
  it('meta-inbound → ai-reply-debounce produces one reply for a burst', async () => {
    const redisUrl = z.string().parse(process.env.REDIS_URL);
    const prefix = `test-meta-${randomUUID()}`;
    const connection = createBullConnection(redisUrl, 'worker', logger);
    const producer = createBullConnection(redisUrl, 'producer', logger);
    const commands = createQueuedRedisClient(redisUrl, logger, 'test');
    const realDebounce = createRedisDebounceStore(commands);
    const realScheduler = createAiReplyScheduler({ connection: producer, prefix, logger });
    const realQueue = createMetaInboundQueue({ connection: producer, prefix, logger });
    const e2eApp = buildTestApp({
      metaProvider: meta,
      metaInboundQueue: realQueue,
      debounceStore: realDebounce,
    });
    const e2eMeta = createMetaInboundWorker({
      connection,
      prefix,
      logger,
      processor: createMetaInboundProcessor({
        metaProvider: meta,
        cipher: TEST_TOKEN_CIPHER,
        storage,
        debounce: realDebounce,
        aiReplies: realScheduler,
        senderRateLimit: {
          limiter: createRedisRateLimiter(commands, `${prefix}:rl`),
          rule: DEFAULT_RATE_LIMITS.metaInboundSender,
        },
        engagement,
        publisher,
        logger,
        now,
      }),
    });
    const e2eReplies = createDebouncedReplyWorker({
      connection,
      prefix,
      logger,
      processor: createDebouncedReplyProcessor({
        engine,
        calendarService: domain.calendarService,
        debounce: realDebounce,
        metaProvider: meta,
        cipher: TEST_TOKEN_CIPHER,
        storage,
        publisher,
        webOrigin: 'http://localhost:3000',
        logger,
        now,
      }),
    });
    try {
      const login = request.agent(e2eApp);
      await login
        .post('/api/v1/auth/login')
        .send({ email: owner.email, password: 'Sup3rSecret!pass' })
        .expect(200);
      const before = meta.sentMessages.length;
      await login
        .post('/api/v1/channels/meta/simulate')
        .send({ scenario: 'whatsapp_burst', customer: 5 })
        .expect(202);
      await vi.waitFor(
        async () => {
          const conv = await conversationFor(owner.me.tenant.id, 5);
          const ai = (await messagesOf(owner.me.tenant.id, conv.id)).filter(
            (r) => r.senderType === 'AI',
          );
          expect(ai).toHaveLength(1);
          expect(ai[0]?.deliveryStatus).toBe('SENT');
        },
        { timeout: 15_000, interval: 250 },
      );
      expect(
        meta.sentMessages.slice(before).filter((m) => m.recipientId === demoCustomer(5).waId),
      ).toHaveLength(1);
      const queue = new Queue(META_INBOUND_QUEUE, { connection: producer, prefix });
      expect(await queue.getFailedCount()).toBe(0);
      await queue.close();
    } finally {
      await e2eMeta.close();
      await e2eReplies.close();
      await realScheduler.close();
      await realQueue.close();
      await closeRedis(connection);
      await closeRedis(producer);
      await closeRedis(commands);
    }
  }, 30_000);
});

afterAll(async () => {
  // Global audit rows reference users; nothing else is global here.
  await prisma.$disconnect();
});
