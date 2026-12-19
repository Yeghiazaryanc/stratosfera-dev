import { withTenantContext } from '@stratosfera/db';
import {
  ErrorResponseSchema,
  MessagePageSchema,
  SandboxConversationSchema,
  SendSandboxMessageResponseSchema,
} from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LlmProvider, LlmProviderError } from '../modules/ai/llm-provider';
import { TestFixtures, buildTestApp, createMemoryRateLimiter } from './helpers/test-app';

const ARMENIAN = /[Ա-և]/;
// 2026-12-14 12:00 Asia/Yerevan (Monday) — inside the default Mon–Fri 09:00–18:00 schedule.
const MONDAY_NOON_YEREVAN = new Date('2026-12-14T08:00:00Z');
// 2026-12-13 12:00 Asia/Yerevan (Sunday) — closed.
const SUNDAY_NOON_YEREVAN = new Date('2026-12-13T08:00:00Z');

let clock = MONDAY_NOON_YEREVAN;
const app = buildTestApp({ now: () => clock });
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;

async function newConversation(agent: Owner['agent']): Promise<string> {
  const res = await agent.post('/api/v1/sandbox/conversations');
  expect(res.status).toBe(201);
  return SandboxConversationSchema.parse(res.body).id;
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'sandbox');
  for (const service of [
    { name: "Կանացի սանրվածք / Women's haircut", durationMinutes: 60, priceMinor: 12_000 },
    { name: 'Մատնահարդարում / Gel manicure', durationMinutes: 75, priceMinor: 10_000 },
  ]) {
    await owner.agent
      .post('/api/v1/services')
      .send({ ...service, currency: 'AMD' })
      .expect(201);
  }
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('POST /sandbox/conversations/:id/messages (MockLlmProvider)', () => {
  it('answers an Armenian-translit price question in Armenian script with catalog prices, persisting messages + usage', async () => {
    clock = MONDAY_NOON_YEREVAN;
    const conversationId = await newConversation(owner.agent);

    const res = await owner.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .set('x-correlation-id', 'sandbox-translit-test')
      .send({ body: 'barev, gner@ inchqan en?' });

    expect(res.status).toBe(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.userMessage).toMatchObject({ senderType: 'CUSTOMER', isAfterHours: false });
    expect(body.assistantMessage.senderType).toBe('AI');
    expect(body.assistantMessage.body).toMatch(ARMENIAN);
    expect(body.assistantMessage.body).toContain('12,000 AMD');
    expect(body.assistantMessage.body).toContain('10,000 AMD');
    expect(body.telemetry).toMatchObject({
      provider: 'mock',
      model: 'gpt-4o-mini',
      detectedLanguage: 'hy-translit',
      isAfterHours: false,
      mediaFallback: false,
      correlationId: 'sandbox-translit-test',
    });
    expect(body.telemetry.promptTokens).toBeGreaterThan(0);
    expect(body.telemetry.estimatedCostUsdMicros).toBeGreaterThan(0);

    const tenantId = owner.me.tenant.id;
    const persisted = await withTenantContext(tenantId, async (tx) => ({
      conversation: await tx.conversation.findUniqueOrThrow({ where: { id: conversationId } }),
      messages: await tx.message.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
      }),
      usage: await tx.aiUsageLog.findMany({ where: { conversationId } }),
    }));
    expect(persisted.conversation.isSandbox).toBe(true);
    expect(persisted.messages.map((m) => m.senderType)).toEqual(['CUSTOMER', 'AI']);
    expect(persisted.messages.every((m) => m.correlationId === 'sandbox-translit-test')).toBe(true);
    expect(persisted.usage).toHaveLength(1);
    expect(persisted.usage[0]).toMatchObject({
      model: 'gpt-4o-mini',
      promptTokens: body.telemetry.promptTokens,
      completionTokens: body.telemetry.completionTokens,
      correlationId: 'sandbox-translit-test',
    });

    const page = MessagePageSchema.parse(
      (await owner.agent.get(`/api/v1/sandbox/conversations/${conversationId}/messages`)).body,
    );
    expect(page.items.map((m) => m.senderType)).toEqual(['AI', 'CUSTOMER']); // newest first
  });

  it('replies in Russian and English to Russian and English questions', async () => {
    const conversationId = await newConversation(owner.agent);
    const send = (text: string) =>
      owner.agent
        .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
        .send({ body: text });

    const ru = SendSandboxMessageResponseSchema.parse((await send('Сколько стоит маникюр?')).body);
    expect(ru.telemetry.detectedLanguage).toBe('ru');
    expect(ru.assistantMessage.body).toMatch(/[А-Яа-я]/);
    expect(ru.assistantMessage.body).toContain('10,000 AMD');
    expect(ru.assistantMessage.body).not.toContain('12,000 AMD');

    const en = SendSandboxMessageResponseSchema.parse((await send('How much is a haircut?')).body);
    expect(en.telemetry.detectedLanguage).toBe('en');
    expect(en.assistantMessage.body).toContain('12,000 AMD');
  });

  it('flags after-hours messages using the tenant timezone', async () => {
    clock = SUNDAY_NOON_YEREVAN;
    const conversationId = await newConversation(owner.agent);
    const res = await owner.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .send({ body: 'Hello!' });
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry.isAfterHours).toBe(true);
    expect(body.userMessage.isAfterHours).toBe(true);
    clock = MONDAY_NOON_YEREVAN;
  });

  it('returns a polite media fallback without calling the LLM when vision is disabled', async () => {
    const conversationId = await newConversation(owner.agent);
    const res = await owner.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .send({ body: '[photo of nails]', contentType: 'IMAGE' });
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry).toMatchObject({ provider: 'none', mediaFallback: true, totalTokens: 0 });
    const usage = await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.aiUsageLog.count({ where: { conversationId } }),
    );
    expect(usage).toBe(0);
  });

  it('returns 404 for a non-sandbox or foreign conversation id', async () => {
    const other = await fixtures.registerOwner(app, 'sandbox-other');
    const foreignId = await newConversation(other.agent);
    const res = await owner.agent
      .post(`/api/v1/sandbox/conversations/${foreignId}/messages`)
      .send({ body: 'hi' });
    expect(res.status).toBe(404);
  });

  it('enforces the monthly token budget (429 TOKEN_BUDGET_EXCEEDED) without persisting the message', async () => {
    const conversationId = await newConversation(owner.agent);
    await owner.agent.patch('/api/v1/ai-config').send({ monthlyTokenBudget: 1 }).expect(200);

    const res = await owner.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .send({ body: 'barev, gner@ inchqan en?' });
    expect(res.status).toBe(429);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('TOKEN_BUDGET_EXCEEDED');

    const count = await withTenantContext(owner.me.tenant.id, (tx) =>
      tx.message.count({ where: { conversationId } }),
    );
    expect(count).toBe(0);
    await owner.agent
      .patch('/api/v1/ai-config')
      .send({ monthlyTokenBudget: 2_000_000 })
      .expect(200);
  });

  it('DELETE resets the sandbox thread', async () => {
    const conversationId = await newConversation(owner.agent);
    expect(
      (await owner.agent.delete(`/api/v1/sandbox/conversations/${conversationId}`)).status,
    ).toBe(204);
    expect(
      (await owner.agent.get(`/api/v1/sandbox/conversations/${conversationId}/messages`)).status,
    ).toBe(404);
  });
});

describe('LLM provider failure', () => {
  const failing: LlmProvider = {
    name: 'openai',
    generateReply: () => Promise.reject(new LlmProviderError('timeout', 'simulated timeout')),
  };
  const failingApp = buildTestApp({ llmProvider: failing, now: () => MONDAY_NOON_YEREVAN });

  it('returns 502 AI_PROVIDER_ERROR and persists the customer message + a SYSTEM note', async () => {
    const { agent, me } = await fixtures.registerOwner(failingApp, 'llm-fail');
    const conversationId = await newConversation(agent);
    const res = await agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .set('x-correlation-id', 'llm-fail-test')
      .send({ body: 'Hello' });

    expect(res.status).toBe(502);
    const { error } = ErrorResponseSchema.parse(res.body);
    expect(error).toMatchObject({ code: 'AI_PROVIDER_ERROR', correlationId: 'llm-fail-test' });
    expect(res.text).not.toMatch(/simulated timeout/);

    const messages = await withTenantContext(me.tenant.id, (tx) =>
      tx.message.findMany({ where: { conversationId }, orderBy: { createdAt: 'asc' } }),
    );
    expect(messages.map((m) => m.senderType)).toEqual(['CUSTOMER', 'SYSTEM']);
  });
});

describe('sandbox rate limit', () => {
  it('limits messages per tenant (429 RATE_LIMITED)', async () => {
    const limitedApp = buildTestApp({
      rateLimiter: createMemoryRateLimiter(),
      rateLimits: { sandboxMessages: { limit: 1, windowSec: 300 } },
    });
    const { agent } = await fixtures.registerOwner(limitedApp, 'sandbox-rl');
    const conversationId = await newConversation(agent);
    const send = () =>
      agent.post(`/api/v1/sandbox/conversations/${conversationId}/messages`).send({ body: 'hi' });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
  });
});

describe('sandbox booking without a connected calendar (demo mode)', () => {
  it('keeps full booking tools: a test booking is created as CONFIRMED / NOT_CONNECTED', async () => {
    clock = MONDAY_NOON_YEREVAN;
    const tenantId = owner.me.tenant.id;
    const connection = await withTenantContext(tenantId, (tx) =>
      tx.channelConnection.findFirst({ where: { tenantId, type: 'GOOGLE_CALENDAR' } }),
    );
    expect(connection).toBeNull();
    const conversationId = await newConversation(owner.agent);
    const res = await owner.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .send({ body: 'uzum em grancvel kanaci sanrvacq vaxy 15:00, anuns Anna e' })
      .expect(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry.bookingAction).toMatchObject({
      action: 'booked',
      // Tuesday 2026-12-15 15:00 Asia/Yerevan.
      startAt: '2026-12-15T11:00:00.000Z',
      calendarSynced: false,
    });
    const row = await withTenantContext(tenantId, (tx) =>
      tx.booking.findUniqueOrThrow({
        where: { id: body.telemetry.bookingAction?.bookingId ?? '' },
      }),
    );
    expect(row).toMatchObject({ status: 'CONFIRMED', calendarSyncStatus: 'NOT_CONNECTED' });
  });
});
