import { withTenantContext } from '@stratosfera/db';
import {
  type AiResumeJobPayload,
  type DebounceJobPayload,
  ErrorResponseSchema,
  InboxConversationSchema,
  SendAgentMessageResponseSchema,
} from '@stratosfera/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBookingDomain } from '../composition';
import { createLogger } from '../lib/logger';
import { DEFAULT_RATE_LIMITS } from '../lib/rate-limiter';
import type { LlmGenerateInput, LlmGenerateOutput } from '../modules/ai/llm-provider';
import { createMediaPreprocessor } from '../modules/ai/media-preprocessor';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { MockMediaProvider } from '../modules/ai/mock-media-provider';
import { MockLlmProvider } from '../modules/ai/mock-provider';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { demoCustomer } from '../modules/channels/meta-simulator';
import { STAFF_REPLY_MARKER, createAiTurnEngine } from '../modules/conversation/ai-turn-engine';
import type { AiResumeScheduler } from '../modules/inbox/ai-resume-queue';
import { processAiResumeJob } from '../modules/inbox/ai-resume-worker';
import { createRecordingInboxPublisher } from '../modules/inbox/inbox-events';
import type { AiReplyScheduler } from '../modules/meta/ai-reply-queue';
import { createDebouncedReplyProcessor } from '../modules/meta/debounce-worker';
import { createMemoryDebounceStore } from '../modules/meta/debounce-store';
import { createMetaInboundProcessor } from '../modules/meta/meta-inbound-worker';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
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
const MIN = 60_000;

/** Records every resume (re)schedule / cancel instead of touching Redis. */
function createRecordingAiResume(): AiResumeScheduler & {
  scheduled: { payload: AiResumeJobPayload; until: Date }[];
  cancelled: string[];
} {
  const scheduled: { payload: AiResumeJobPayload; until: Date }[] = [];
  const cancelled: string[] = [];
  return {
    scheduled,
    cancelled,
    schedule(payload, until) {
      scheduled.push({ payload, until });
      return Promise.resolve();
    },
    cancel(conversationId) {
      cancelled.push(conversationId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

/** Mock LLM that keeps the history of every turn it answered. */
class RecordingLlm extends MockLlmProvider {
  readonly inputs: LlmGenerateInput[] = [];
  override generateReply(input: LlmGenerateInput, signal: AbortSignal): Promise<LlmGenerateOutput> {
    this.inputs.push(input);
    return super.generateReply(input, signal);
  }
}

const meta = new MockMetaProvider({ instance: 'pause' });
const inboundQueue = createRecordingMetaInboundQueue();
const debounce = createMemoryDebounceStore();
const publisher = createRecordingInboxPublisher();
const engagement = createRecordingEngagementScheduler();
const storage = createTestStorage();
const mail = new MockEmailProvider();
const aiResume = createRecordingAiResume();

const app = buildTestApp({
  metaProvider: meta,
  metaInboundQueue: inboundQueue,
  debounceStore: debounce,
  inboxPublisher: publisher,
  engagementScheduler: engagement,
  objectStorage: storage,
  emailProvider: mail,
  aiResumeScheduler: aiResume,
});
const fixtures = new TestFixtures();

const scheduled: DebounceJobPayload[] = [];
const aiReplies: AiReplyScheduler = {
  schedule(payload) {
    scheduled.push(payload);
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

const llm = new RecordingLlm();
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
  aiResume,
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
  aiResume,
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
  logger,
  now,
});

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;
let tenantId: string;

async function drainInbound(): Promise<void> {
  while (inboundQueue.payloads.length > 0) {
    const payload = inboundQueue.payloads.shift();
    if (payload !== undefined) await inbound.process(payload);
  }
}

async function drainReplies() {
  const outcomes = [];
  while (scheduled.length > 0) {
    const job = scheduled.shift();
    if (job !== undefined) outcomes.push(await replies.process(job));
  }
  return outcomes;
}

async function customerSays(slot: number, text: string): Promise<void> {
  await owner.agent
    .post('/api/v1/channels/meta/simulate')
    .send({ scenario: 'whatsapp_message', customer: slot, text })
    .expect(202);
  await drainInbound();
}

async function pauseState(conversationId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: {
        mode: true,
        aiPausedUntil: true,
        handoffReason: true,
        humanTakeoverAt: true,
        unreadCount: true,
      },
    }),
  );
}

async function conversationId(slot: number): Promise<string> {
  const row = await withTenantContext(tenantId, (tx) =>
    tx.conversation.findFirstOrThrow({
      where: { isSandbox: false, contact: { externalUserId: demoCustomer(slot).waId } },
      select: { id: true },
    }),
  );
  return row.id;
}

/** Opens a fresh AI conversation for `slot` (one customer message, AI not yet run). */
async function openConversation(slot: number): Promise<string> {
  await customerSays(slot, 'Barev');
  scheduled.length = 0;
  return conversationId(slot);
}

async function agentReply(id: string, body: string) {
  const res = await owner.agent
    .post(`/api/v1/inbox/conversations/${id}/messages`)
    .send({ body })
    .expect(201);
  return SendAgentMessageResponseSchema.parse(res.body);
}

async function setPausedUntil(id: string, until: Date): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    tx.conversation.update({ where: { id }, data: { aiPausedUntil: until } }),
  );
}

async function auditCount(action: string, resourceId: string): Promise<number> {
  return withTenantContext(tenantId, (tx) =>
    tx.auditLog.count({ where: { tenantId, action, resourceId } }),
  );
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'pause-a');
  tenantId = owner.me.tenant.id;
  await owner.agent.patch('/api/v1/ai-config').send({ messageDebounceSeconds: 1 }).expect(200);
  await owner.agent
    .post('/api/v1/channels/meta/whatsapp/connect')
    .send({ method: 'mock', coexistence: true })
    .expect(200);
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(() => {
  inboundQueue.payloads.length = 0;
  scheduled.length = 0;
  aiResume.scheduled.length = 0;
  aiResume.cancelled.length = 0;
  publisher.events.length = 0;
});

describe('Auto-pause on a human reply (timed)', () => {
  it('an Inbox reply pauses for 30 min, schedules the resume job, and a 2nd reply extends it', async () => {
    const id = await openConversation(1);
    const before = Date.now();
    const first = await agentReply(id, 'Hi, Anna from the salon');
    expect(first.conversation).toMatchObject({
      mode: 'HUMAN',
      handoffReason: 'human_reply_pause',
      pauseKind: 'timed',
    });
    const state = await pauseState(id);
    const until = state.aiPausedUntil?.getTime() ?? 0;
    expect(until).toBeGreaterThanOrEqual(before + 30 * MIN);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * MIN);
    expect(aiResume.scheduled).toHaveLength(1);
    expect(aiResume.scheduled[0]?.payload).toMatchObject({ tenantId, conversationId: id });
    expect(aiResume.scheduled[0]?.until).toEqual(state.aiPausedUntil);
    expect(await auditCount('conversation.paused.human_reply', id)).toBe(1);

    // Shrink the remaining pause, then reply again → extended back to +30 min.
    await setPausedUntil(id, new Date(Date.now() + 5 * MIN));
    await agentReply(id, 'Let me check the schedule');
    const extended = await pauseState(id);
    expect(extended.aiPausedUntil?.getTime() ?? 0).toBeGreaterThan(Date.now() + 29 * MIN);
    expect(extended.humanTakeoverAt).toEqual(state.humanTakeoverAt);
    expect(aiResume.scheduled.at(-1)?.until).toEqual(extended.aiPausedUntil);
    expect(await auditCount('conversation.pause_extended.human_reply', id)).toBe(1);
  });

  it('messages during the pause are stored unread and never trigger an AI turn', async () => {
    const id = await openConversation(2);
    await agentReply(id, 'Hello!');
    const unreadBefore = (await pauseState(id)).unreadCount;
    await customerSays(2, 'Is 5pm ok?');
    await customerSays(2, 'Or 6pm?');
    expect(scheduled).toHaveLength(0);
    expect((await pauseState(id)).unreadCount).toBe(unreadBefore + 2);
  });

  it('uses the configured pause length (30–60) and rejects values outside it', async () => {
    await owner.agent.patch('/api/v1/ai-config').send({ humanReplyPauseMinutes: 45 }).expect(200);
    const bad = await owner.agent.patch('/api/v1/ai-config').send({ humanReplyPauseMinutes: 20 });
    expect(bad.status).toBe(400);
    expect(ErrorResponseSchema.parse(bad.body).error.code).toBe('VALIDATION_ERROR');
    try {
      const id = await openConversation(3);
      await agentReply(id, 'Hi');
      const until = (await pauseState(id)).aiPausedUntil?.getTime() ?? 0;
      expect(until).toBeGreaterThan(Date.now() + 44 * MIN);
      expect(until).toBeLessThanOrEqual(Date.now() + 45 * MIN);
    } finally {
      await owner.agent.patch('/api/v1/ai-config').send({ humanReplyPauseMinutes: 30 }).expect(200);
    }
  });

  it('a WhatsApp Business app echo starts a timed pause too', async () => {
    const id = await openConversation(4);
    await owner.agent
      .post('/api/v1/channels/meta/simulate')
      .send({ scenario: 'coexistence_echo', customer: 4 })
      .expect(202);
    await drainInbound();
    const state = await pauseState(id);
    expect(state).toMatchObject({ mode: 'HUMAN', handoffReason: 'coexistence_phone_reply' });
    expect(state.aiPausedUntil?.getTime() ?? 0).toBeGreaterThan(Date.now() + 29 * MIN);
    expect(aiResume.scheduled.map((s) => s.payload.conversationId)).toEqual([id]);
  });
});

describe('Permanent handover', () => {
  it('Take over upgrades a timed pause to permanent and cancels the resume job', async () => {
    const id = await openConversation(5);
    await agentReply(id, 'Hi');
    const res = await owner.agent
      .patch(`/api/v1/inbox/conversations/${id}/mode`)
      .send({ mode: 'HUMAN' })
      .expect(200);
    expect(InboxConversationSchema.parse(res.body)).toMatchObject({
      mode: 'HUMAN',
      handoffReason: 'manual_takeover',
      aiPausedUntil: null,
      pauseKind: 'permanent',
    });
    expect(aiResume.cancelled).toContain(id);
  });

  it('a reply on a permanent handover keeps it permanent and schedules nothing', async () => {
    const id = await conversationId(5);
    aiResume.scheduled.length = 0;
    const reply = await agentReply(id, 'Still with you');
    expect(reply.conversation).toMatchObject({
      handoffReason: 'manual_takeover',
      aiPausedUntil: null,
      pauseKind: 'permanent',
    });
    expect(aiResume.scheduled).toHaveLength(0);
  });

  it('Resume AI clears every pause field and cancels the job', async () => {
    const id = await conversationId(5);
    const res = await owner.agent
      .patch(`/api/v1/inbox/conversations/${id}/mode`)
      .send({ mode: 'AI' })
      .expect(200);
    expect(InboxConversationSchema.parse(res.body)).toMatchObject({
      mode: 'AI',
      handoffReason: null,
      aiPausedUntil: null,
      pauseKind: null,
    });
    expect(aiResume.cancelled).toContain(id);
  });
});

describe('Auto-resume', () => {
  it('the resume job is a no-op before the pause ends and resumes after it', async () => {
    const id = await openConversation(6);
    await agentReply(id, 'Hi');
    const payload = { tenantId, conversationId: id, correlationId: 'it-resume' };
    expect(await processAiResumeJob(payload, { publisher })).toEqual({ status: 'skipped' });
    expect((await pauseState(id)).mode).toBe('HUMAN');

    await setPausedUntil(id, new Date(Date.now() - 1_000));
    publisher.events.length = 0;
    expect(await processAiResumeJob(payload, { publisher })).toEqual({ status: 'resumed' });
    expect(await pauseState(id)).toMatchObject({
      mode: 'AI',
      aiPausedUntil: null,
      handoffReason: null,
      humanTakeoverAt: null,
    });
    expect(publisher.events).toEqual([
      { tenantId, type: 'conversation.updated', conversationId: id },
    ]);
    expect(await auditCount('conversation.resumed.auto', id)).toBe(1);
    // Never retro-replies: resuming schedules no AI turn.
    expect(scheduled).toHaveLength(0);
    // Replaying the job is harmless.
    expect(await processAiResumeJob(payload, { publisher })).toEqual({ status: 'skipped' });
  });

  it('a takeover racing the resume job wins (conditional update matches nothing)', async () => {
    const id = await openConversation(7);
    await agentReply(id, 'Hi');
    await setPausedUntil(id, new Date(Date.now() - 1_000));
    await owner.agent
      .patch(`/api/v1/inbox/conversations/${id}/mode`)
      .send({ mode: 'HUMAN' })
      .expect(200);
    const outcome = await processAiResumeJob(
      { tenantId, conversationId: id, correlationId: 'it-race' },
      { publisher },
    );
    expect(outcome).toEqual({ status: 'skipped' });
    expect(await pauseState(id)).toMatchObject({
      mode: 'HUMAN',
      aiPausedUntil: null,
      handoffReason: 'manual_takeover',
    });
  });

  it('lazy fallback: the next customer message after an expired pause resumes the AI and keeps staff context', async () => {
    const id = await openConversation(8);
    await agentReply(id, 'We can do 18:00 tomorrow with a 10% discount');
    await customerSays(8, 'great, thinking about it'); // during the pause → no AI turn
    expect(scheduled).toHaveLength(0);

    // The resume job was lost (e.g. Redis flushed) and the pause has ended.
    await setPausedUntil(id, new Date(Date.now() - 1_000));
    publisher.events.length = 0;
    await customerSays(8, 'ok, book me please');
    expect((await pauseState(id)).mode).toBe('AI');
    expect(scheduled).toHaveLength(1);
    expect(publisher.events).toContainEqual({
      tenantId,
      type: 'conversation.updated',
      conversationId: id,
    });
    expect(await auditCount('conversation.resumed.auto', id)).toBe(1);

    llm.inputs.length = 0;
    await drainReplies();
    const history = llm.inputs.at(-1)?.history ?? [];
    expect(history).toContainEqual({
      role: 'assistant',
      content: `${STAFF_REPLY_MARKER} We can do 18:00 tomorrow with a 10% discount`,
    });
    expect(history).toContainEqual({ role: 'user', content: 'great, thinking about it' });
  });
});

describe('Database guards', () => {
  it('rejects ai_paused_until on an AI-mode conversation (CHECK)', async () => {
    const id = await conversationId(6);
    await expect(
      withTenantContext(
        tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE conversations SET mode = 'AI', ai_paused_until = now() WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/chk_conversations_pause_mode/);
  });

  it('rejects a pause length outside 30–60 (CHECK)', async () => {
    await expect(
      withTenantContext(
        tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE ai_configs SET human_reply_pause_minutes = 61 WHERE tenant_id = ${tenantId}::uuid`,
      ),
    ).rejects.toThrow(/chk_ai_configs_human_reply_pause_minutes/);
  });
});
