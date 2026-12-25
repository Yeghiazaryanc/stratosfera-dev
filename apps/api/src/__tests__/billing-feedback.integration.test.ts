import { randomUUID } from 'node:crypto';
import { prisma, withTenantContext } from '@stratosfera/db';
import {
  BillingSummaryResponseSchema,
  CheckoutResponseSchema,
  DashboardSummaryResponseSchema,
  type DebounceJobPayload,
  ErrorResponseSchema,
  type PlanTier,
  PortalResponseSchema,
  SimulateMetaResponseSchema,
  type SubscriptionStatus,
  usagePeriodKey,
} from '@stratosfera/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBookingDomain } from '../composition';
import { createLogger } from '../lib/logger';
import { DEFAULT_RATE_LIMITS } from '../lib/rate-limiter';
import { createMediaPreprocessor } from '../modules/ai/media-preprocessor';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { MockMediaProvider } from '../modules/ai/mock-media-provider';
import { MockLlmProvider } from '../modules/ai/mock-provider';
import { MOCK_PRICE_IDS } from '../modules/billing/billing-provider';
import { signPaddlePayload } from '../modules/billing/paddle-signature';
import { claimQuotaAlert } from '../modules/billing/quota.service';
import { createTenantLinkSigner, deriveTenantLinkKey } from '../modules/billing/tenant-link';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { createAiTurnEngine } from '../modules/conversation/ai-turn-engine';
import { createRecordingInboxPublisher } from '../modules/inbox/inbox-events';
import type { AiReplyScheduler } from '../modules/meta/ai-reply-queue';
import { createDebouncedReplyProcessor } from '../modules/meta/debounce-worker';
import { createMemoryDebounceStore } from '../modules/meta/debounce-store';
import { createMetaInboundProcessor } from '../modules/meta/meta-inbound-worker';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  TEST_ACCESS_SECRET,
  TEST_BILLING_RUNTIME,
  TEST_FEEDBACK_EMAIL,
  TEST_PADDLE_WEBHOOK_SECRET,
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createCapturingLogger,
  createMemoryRateLimiter,
  createRecordingEngagementScheduler,
  createRecordingMetaInboundQueue,
  createRecordingReminderScheduler,
  createRecordingWebhookScheduler,
  createTestStorage,
} from './helpers/test-app';

const logger = createLogger({ level: 'silent' });
const now = () => new Date();

const meta = new MockMetaProvider({ instance: 'billing' });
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
  // Real production limits for feedback (5 / hour per user).
  rateLimiter: createMemoryRateLimiter(),
  rateLimits: {
    feedback: { limit: 5, windowSec: 3600 },
    metaSimulate: { limit: 1_000, windowSec: 60 },
  },
});
const fixtures = new TestFixtures();
const tenantLink = createTenantLinkSigner(deriveTenantLinkKey(TEST_ACCESS_SECRET));

// ---- Omnichannel AI reply pipeline (same seams as the worker) ----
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
const engine = createAiTurnEngine({
  llmProvider: new MockLlmProvider(),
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

// ---- helpers ----

interface PaddleEventInput {
  eventId?: string;
  eventType: string;
  occurredAt?: Date;
  subscriptionId: string;
  customerId: string;
  priceId: string;
  status?: 'active' | 'past_due' | 'canceled' | 'trialing' | 'paused';
  customData?: unknown;
  cancelScheduled?: boolean;
}

function paddleEvent(input: PaddleEventInput): string {
  const start = new Date();
  const end = new Date(start.getTime() + 30 * 24 * 3600 * 1000);
  return JSON.stringify({
    event_id: input.eventId ?? `evt_${randomUUID()}`,
    event_type: input.eventType,
    occurred_at: (input.occurredAt ?? new Date()).toISOString(),
    notification_id: `ntf_${randomUUID()}`,
    data: {
      id: input.subscriptionId,
      status: input.status ?? 'active',
      customer_id: input.customerId,
      items: [{ price: { id: input.priceId }, quantity: 1 }],
      current_billing_period: { starts_at: start.toISOString(), ends_at: end.toISOString() },
      scheduled_change:
        input.cancelScheduled === true
          ? { action: 'cancel', effective_at: end.toISOString(), resume_at: null }
          : null,
      custom_data: input.customData ?? null,
    },
  });
}

/** A paid `transaction.completed`: no status and no plan, only ids and the period. */
function transactionEvent(input: {
  eventId?: string;
  occurredAt: Date;
  subscriptionId: string | null;
  customerId: string;
  periodEnd: Date;
  customData?: unknown;
}): string {
  const start = new Date(input.periodEnd.getTime() - 30 * 24 * 3600 * 1000);
  return JSON.stringify({
    event_id: input.eventId ?? `evt_${randomUUID()}`,
    event_type: 'transaction.completed',
    occurred_at: input.occurredAt.toISOString(),
    data: {
      id: `txn_${randomUUID()}`,
      subscription_id: input.subscriptionId,
      customer_id: input.customerId,
      billing_period: { starts_at: start.toISOString(), ends_at: input.periodEnd.toISOString() },
      custom_data: input.customData ?? null,
    },
  });
}

function ledgerRow(eventId: string) {
  return prisma.billingWebhookEvent.findUnique({ where: { eventId } });
}

function postPaddle(raw: string, signature?: string, target = app) {
  const req = request(target)
    .post('/api/v1/webhooks/paddle')
    .set('content-type', 'application/json');
  return (
    signature === undefined
      ? req
      : req.set(
          'paddle-signature',
          signature === 'auto'
            ? signPaddlePayload(raw, TEST_PADDLE_WEBHOOK_SECRET, Date.now() / 1000)
            : signature,
        )
  ).send(raw);
}

async function subscriptionOf(tenantId: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.subscription.findUniqueOrThrow({ where: { tenantId } }),
  );
}

async function setSubscription(
  tenantId: string,
  data: { plan: PlanTier; status: SubscriptionStatus },
): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    tx.subscription.update({ where: { tenantId }, data: { ...data, trialEndsAt: null } }),
  );
}

async function auditCount(tenantId: string, action: string): Promise<number> {
  return withTenantContext(tenantId, (tx) => tx.auditLog.count({ where: { tenantId, action } }));
}

async function getBilling(agent: Owner['agent']) {
  const res = await agent.get('/api/v1/billing');
  expect(res.status).toBe(200);
  return BillingSummaryResponseSchema.parse(res.body);
}

async function connectWhatsApp(owner: Owner): Promise<void> {
  const res = await owner.agent
    .post('/api/v1/channels/meta/whatsapp/connect')
    .send({ method: 'mock', coexistence: false });
  expect(res.status).toBe(200);
}

async function customerSays(owner: Owner, customer: number, text: string) {
  const res = await owner.agent
    .post('/api/v1/channels/meta/simulate')
    .send({ scenario: 'whatsapp_message', customer, text });
  expect(res.status).toBe(202);
  SimulateMetaResponseSchema.parse(res.body);
  while (inboundQueue.payloads.length > 0) {
    const payload = inboundQueue.payloads.shift();
    if (payload !== undefined) await inbound.process(payload);
  }
  const outcomes = [];
  while (scheduled.length > 0) {
    const job = scheduled.shift();
    if (job !== undefined) outcomes.push(await replies.process(job));
  }
  return outcomes;
}

/** Seeds `count` billable (non-sandbox) AI replies this month. */
async function seedAiReplies(tenantId: string, count: number, voice = false): Promise<void> {
  await withTenantContext(tenantId, async (tx) => {
    const conversation = await tx.conversation.findFirstOrThrow({
      where: { tenantId, isSandbox: false },
      select: { id: true },
    });
    await tx.message.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        tenantId,
        conversationId: conversation.id,
        senderType: 'AI' as const,
        body: `seeded reply ${String(i)}`,
        deliveryStatus: 'SENT' as const,
        isVoiceReply: voice,
      })),
    });
  });
}

/** Quota alerts are localized by the workspace language (new workspaces default to HY). */
const QUOTA_SUBJECTS = {
  '80': ['80% of monthly AI replies used', 'պատասխանների 80%-ը'],
  '100': ['monthly AI reply limit reached', 'սահմանաչափը սպառվել է'],
} as const;

function quotaEmails(to: string, level: '80' | '100') {
  return mail.deliveries.filter(
    (d) => d.to === to && QUOTA_SUBJECTS[level].some((needle) => d.subject.includes(needle)),
  );
}

let owner: Owner;
let other: Owner;

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'billing-a');
  other = await fixtures.registerOwner(app, 'billing-b');
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(() => {
  inboundQueue.payloads.length = 0;
  scheduled.length = 0;
});

// ---------------------------------------------------------------------------

describe('POST /api/v1/webhooks/paddle', () => {
  const subId = `sub_${randomUUID()}`;
  const custId = `ctm_${randomUUID()}`;

  it('rejects missing, invalid and stale signatures with 401 (fail closed)', async () => {
    const raw = paddleEvent({
      eventType: 'subscription.activated',
      subscriptionId: subId,
      customerId: custId,
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
      customData: tenantLink.sign(owner.me.tenant.id),
    });
    expect((await postPaddle(raw)).status).toBe(401);
    expect(
      (await postPaddle(raw, `ts=${String(Math.floor(Date.now() / 1000))};h1=${'0'.repeat(64)}`))
        .status,
    ).toBe(401);
    const wrongSecret = signPaddlePayload(raw, 'not-the-secret', Date.now() / 1000);
    expect((await postPaddle(raw, wrongSecret)).status).toBe(401);
    const stale = signPaddlePayload(raw, TEST_PADDLE_WEBHOOK_SECRET, Date.now() / 1000 - 301);
    expect((await postPaddle(raw, stale)).status).toBe(401);
    const tampered = raw.replace('active', 'past_due');
    const signedOriginal = signPaddlePayload(raw, TEST_PADDLE_WEBHOOK_SECRET, Date.now() / 1000);
    expect((await postPaddle(tampered, signedOriginal)).status).toBe(401);
    // Nothing changed.
    expect(await subscriptionOf(owner.me.tenant.id)).toMatchObject({
      status: 'TRIALING',
      plan: 'PRO',
      paddleSubscriptionId: null,
    });
  });

  it('applies a signed subscription.activated for VIP; a duplicate event_id is an idempotent 200', async () => {
    const eventId = `evt_${randomUUID()}`;
    const raw = paddleEvent({
      eventId,
      eventType: 'subscription.activated',
      subscriptionId: subId,
      customerId: custId,
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
      customData: tenantLink.sign(owner.me.tenant.id),
    });
    const first = await postPaddle(raw, 'auto');
    expect(first.status).toBe(200);
    const sub = await subscriptionOf(owner.me.tenant.id);
    expect(sub).toMatchObject({
      plan: 'BUSINESS_VIP',
      status: 'ACTIVE',
      trialEndsAt: null,
      paddleSubscriptionId: subId,
      paddleCustomerId: custId,
      paddlePriceId: MOCK_PRICE_IDS.BUSINESS_VIP,
      cancelAtPeriodEnd: false,
    });
    expect(sub.currentPeriodEnd).not.toBeNull();
    expect(await auditCount(owner.me.tenant.id, 'billing.subscription.updated')).toBe(1);

    const again = await postPaddle(raw, 'auto');
    expect(again.status).toBe(200);
    expect(await auditCount(owner.me.tenant.id, 'billing.subscription.updated')).toBe(1);

    const billing = await getBilling(owner.agent);
    expect(billing).toMatchObject({
      plan: 'BUSINESS_VIP',
      status: 'ACTIVE',
      hasPaddleSubscription: true,
      billingMode: 'mock',
      paddleClientConfig: null,
      usage: { aiRepliesLimit: 15_000, voiceRepliesLimit: 500 },
    });
  });

  it('routes later events by the known subscription id (no custom_data needed)', async () => {
    const raw = paddleEvent({
      eventType: 'subscription.past_due',
      subscriptionId: subId,
      customerId: custId,
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
      status: 'past_due',
    });
    expect((await postPaddle(raw, 'auto')).status).toBe(200);
    expect((await subscriptionOf(owner.me.tenant.id)).status).toBe('PAST_DUE');
    const billing = await getBilling(owner.agent);
    expect(billing.aiPausedReason).toBe('subscription_inactive');

    const recovered = paddleEvent({
      eventType: 'subscription.updated',
      subscriptionId: subId,
      customerId: custId,
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
    });
    expect((await postPaddle(recovered, 'auto')).status).toBe(200);
    expect((await subscriptionOf(owner.me.tenant.id)).status).toBe('ACTIVE');
  });

  it('ignores an out-of-order (older) event so it never reverts a newer plan / status', async () => {
    const before = await subscriptionOf(owner.me.tenant.id);
    const older = paddleEvent({
      eventType: 'subscription.updated',
      occurredAt: new Date(Date.now() - 60 * 60 * 1000),
      subscriptionId: subId,
      customerId: custId,
      priceId: MOCK_PRICE_IDS.STARTER,
      status: 'canceled',
    });
    expect((await postPaddle(older, 'auto')).status).toBe(200);
    const after = await subscriptionOf(owner.me.tenant.id);
    expect(after).toMatchObject({ plan: 'BUSINESS_VIP', status: 'ACTIVE' });
    expect(after.lastPaddleEventAt).toEqual(before.lastPaddleEventAt);
    expect(await auditCount(owner.me.tenant.id, 'billing.webhook.stale_skipped')).toBe(1);
  });

  it('never re-points a live subscription to a different Paddle subscription from a new checkout', async () => {
    const hijack = paddleEvent({
      eventType: 'subscription.activated',
      subscriptionId: `sub_${randomUUID()}`,
      customerId: `ctm_${randomUUID()}`,
      priceId: MOCK_PRICE_IDS.STARTER,
      customData: tenantLink.sign(owner.me.tenant.id),
    });
    expect((await postPaddle(hijack, 'auto')).status).toBe(200);
    expect(await subscriptionOf(owner.me.tenant.id)).toMatchObject({
      plan: 'BUSINESS_VIP',
      status: 'ACTIVE',
      paddleSubscriptionId: subId,
    });
    expect(await auditCount(owner.me.tenant.id, 'billing.webhook.conflict_skipped')).toBe(1);
  });

  it('does not link a subscription from a forged or unsigned custom_data.tenantId', async () => {
    const target = other.me.tenant.id;
    for (const customData of [
      { tenantId: target },
      { tenantId: target, tenantSig: 'a'.repeat(64) },
      { tenantId: target, tenantSig: tenantLink.sign(owner.me.tenant.id).tenantSig },
    ]) {
      const raw = paddleEvent({
        eventType: 'subscription.activated',
        subscriptionId: `sub_${randomUUID()}`,
        customerId: `ctm_${randomUUID()}`,
        priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
        customData,
      });
      expect((await postPaddle(raw, 'auto')).status).toBe(200);
    }
    expect(await subscriptionOf(target)).toMatchObject({
      plan: 'PRO',
      status: 'TRIALING',
      paddleSubscriptionId: null,
    });
    expect(await auditCount(target, 'billing.subscription.updated')).toBe(0);
  });

  it('records unhandled event types and answers 200; rejects non-JSON content types', async () => {
    const raw = JSON.stringify({
      event_id: `evt_${randomUUID()}`,
      event_type: 'customer.updated',
      occurred_at: new Date().toISOString(),
      data: { id: 'ctm_x' },
    });
    expect((await postPaddle(raw, 'auto')).status).toBe(200);
    const res = await request(app)
      .post('/api/v1/webhooks/paddle')
      .set('content-type', 'text/plain')
      .send('hello');
    expect(res.status).toBe(415);
  });
});

describe('Paddle ordering and redelivery', () => {
  const DAY_MS = 24 * 3600 * 1000;
  // `app` keeps the real signup limit (10 per 15 min); do not use it up here.
  const signupApp = buildTestApp();

  it('activates when a later-stamped transaction arrives before the activation', async () => {
    const shop = await fixtures.registerOwner(signupApp, 'paddle-order');
    const tenantId = shop.me.tenant.id;
    const ids = { subscriptionId: `sub_${randomUUID()}`, customerId: `ctm_${randomUUID()}` };
    const customData = tenantLink.sign(tenantId);
    const t0 = Date.now() - 60_000;

    const paid = transactionEvent({
      ...ids,
      customData,
      occurredAt: new Date(t0 + 5_000),
      periodEnd: new Date(t0 + 30 * DAY_MS),
    });
    expect((await postPaddle(paid, 'auto')).status).toBe(200);
    expect(await subscriptionOf(tenantId)).toMatchObject({
      paddleSubscriptionId: ids.subscriptionId,
      lastPaddleEventAt: null,
    });

    const activated = paddleEvent({
      ...ids,
      customData,
      eventType: 'subscription.activated',
      occurredAt: new Date(t0 + 1_000),
      priceId: MOCK_PRICE_IDS.STARTER,
    });
    expect((await postPaddle(activated, 'auto')).status).toBe(200);
    expect(await subscriptionOf(tenantId)).toMatchObject({
      status: 'ACTIVE',
      plan: 'STARTER',
      trialEndsAt: null,
      lastPaddleEventAt: new Date(t0 + 1_000),
    });
  });

  it('never moves the billing period back when transactions arrive out of order', async () => {
    const shop = await fixtures.registerOwner(signupApp, 'paddle-period');
    const tenantId = shop.me.tenant.id;
    const ids = { subscriptionId: `sub_${randomUUID()}`, customerId: `ctm_${randomUUID()}` };
    const customData = tenantLink.sign(tenantId);
    const t0 = Date.now() - 60_000;
    const newerEnd = new Date(t0 + 60 * DAY_MS);
    const newer = transactionEvent({
      ...ids,
      customData,
      occurredAt: new Date(t0 + 9_000),
      periodEnd: newerEnd,
    });
    const older = transactionEvent({
      ...ids,
      occurredAt: new Date(t0),
      periodEnd: new Date(t0 + 30 * DAY_MS),
    });
    expect((await postPaddle(newer, 'auto')).status).toBe(200);
    expect((await postPaddle(older, 'auto')).status).toBe(200);
    expect((await subscriptionOf(tenantId)).currentPeriodEnd).toEqual(newerEnd);
  });

  it('answers 500 for an unmapped price, records nothing, and applies the retry once mapped', async () => {
    const shop = await fixtures.registerOwner(signupApp, 'paddle-price');
    const tenantId = shop.me.tenant.id;
    const eventId = `evt_${randomUUID()}`;
    const priceId = `pri_${randomUUID()}`;
    const raw = paddleEvent({
      eventId,
      eventType: 'subscription.activated',
      subscriptionId: `sub_${randomUUID()}`,
      customerId: `ctm_${randomUUID()}`,
      priceId,
      customData: tenantLink.sign(tenantId),
    });
    expect((await postPaddle(raw, 'auto')).status).toBe(500);
    expect(await ledgerRow(eventId)).toBeNull();
    expect(await subscriptionOf(tenantId)).toMatchObject({
      status: 'TRIALING',
      paddleSubscriptionId: null,
      lastPaddleEventAt: null,
    });

    const fixedApp = buildTestApp({
      billing: { ...TEST_BILLING_RUNTIME, prices: { ...MOCK_PRICE_IDS, BUSINESS_VIP: priceId } },
    });
    expect((await postPaddle(raw, 'auto', fixedApp)).status).toBe(200);
    expect(await subscriptionOf(tenantId)).toMatchObject({
      status: 'ACTIVE',
      plan: 'BUSINESS_VIP',
    });
    expect(await ledgerRow(eventId)).not.toBeNull();
    // Processed now: a further delivery is an idempotent 200.
    expect((await postPaddle(raw, 'auto', fixedApp)).status).toBe(200);
    expect(await auditCount(tenantId, 'billing.subscription.updated')).toBe(1);
  });

  it('answers 500 for an unlinked event, records nothing, and applies the retry once linked', async () => {
    const shop = await fixtures.registerOwner(signupApp, 'paddle-unlinked');
    const tenantId = shop.me.tenant.id;
    const eventId = `evt_${randomUUID()}`;
    const ids = { subscriptionId: `sub_${randomUUID()}`, customerId: `ctm_${randomUUID()}` };
    const linkedAt = Date.now() - 60_000;
    const raw = paddleEvent({
      ...ids,
      eventId,
      eventType: 'subscription.updated',
      occurredAt: new Date(linkedAt + 10_000),
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
    });
    expect((await postPaddle(raw, 'auto')).status).toBe(500);
    expect((await postPaddle(raw, 'auto')).status).toBe(500);
    expect(await ledgerRow(eventId)).toBeNull();

    const link = paddleEvent({
      ...ids,
      eventType: 'subscription.activated',
      occurredAt: new Date(linkedAt),
      priceId: MOCK_PRICE_IDS.STARTER,
      customData: tenantLink.sign(tenantId),
    });
    expect((await postPaddle(link, 'auto')).status).toBe(200);
    expect((await postPaddle(raw, 'auto')).status).toBe(200);
    expect(await subscriptionOf(tenantId)).toMatchObject({
      status: 'ACTIVE',
      plan: 'BUSINESS_VIP',
    });
    expect(await ledgerRow(eventId)).toMatchObject({ tenantId });
  });

  it('logs ids but no customer data for unlinked and forged events', async () => {
    const { logger: captured, output } = createCapturingLogger();
    const loggedApp = buildTestApp({ logger: captured });
    const base = {
      eventType: 'subscription.activated',
      subscriptionId: `sub_${randomUUID()}`,
      customerId: `ctm_${randomUUID()}`,
      priceId: MOCK_PRICE_IDS.PRO,
    };
    const note = 'person@example.com';
    const unlinked = paddleEvent({ ...base, eventId: 'evt_log_unlinked', customData: { note } });
    expect((await postPaddle(unlinked, 'auto', loggedApp)).status).toBe(500);
    const forged = paddleEvent({
      ...base,
      eventId: 'evt_log_forged',
      customData: { note, tenantId: other.me.tenant.id },
    });
    expect((await postPaddle(forged, 'auto', loggedApp)).status).toBe(200);
    expect(await ledgerRow('evt_log_forged')).toBeNull();

    const lines = output().split('\n');
    const unlinkedLine = lines.find((l) => l.includes('evt_log_unlinked')) ?? '';
    const forgedLine = lines.find((l) => l.includes('evt_log_forged')) ?? '';
    expect(JSON.parse(unlinkedLine)).toMatchObject({
      level: 50,
      eventType: 'subscription.activated',
      priceId: MOCK_PRICE_IDS.PRO,
      tenantId: null,
    });
    expect(JSON.parse(forgedLine)).toMatchObject({ level: 50, security: true });
    expect(output()).not.toContain(note);
  });
});

/** The single captured JSON log line that mentions `eventId` at `level`. */
function logLine(output: string, eventId: string, level: number): unknown {
  const matches = output
    .split('\n')
    .filter((line) => line.includes(eventId))
    .map((line): unknown => JSON.parse(line))
    .filter(
      (line) =>
        typeof line === 'object' && line !== null && 'level' in line && line.level === level,
    );
  expect(matches).toHaveLength(1);
  return matches[0];
}

describe('Paddle tenant lookup order', () => {
  const lookupApp = buildTestApp();
  const sharedCustomer = `ctm_${randomUUID()}`;
  const firstSub = `sub_${randomUUID()}`;
  let first: Owner;
  let second: Owner;

  beforeAll(async () => {
    first = await fixtures.registerOwner(lookupApp, 'paddle-shared-a');
    second = await fixtures.registerOwner(lookupApp, 'paddle-shared-b');
    const activated = paddleEvent({
      eventType: 'subscription.activated',
      subscriptionId: firstSub,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.STARTER,
      customData: tenantLink.sign(first.me.tenant.id),
    });
    expect((await postPaddle(activated, 'auto')).status).toBe(200);
  });

  it('rejects an invalid signature without falling back to the unique customer', async () => {
    const { logger: captured, output } = createCapturingLogger();
    const eventId = `evt_${randomUUID()}`;
    const before = await subscriptionOf(first.me.tenant.id);
    const forged = paddleEvent({
      eventId,
      eventType: 'subscription.canceled',
      status: 'canceled',
      subscriptionId: `sub_${randomUUID()}`,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.STARTER,
      customData: { tenantId: second.me.tenant.id, tenantSig: 'a'.repeat(64) },
    });
    const res = await postPaddle(forged, 'auto', buildTestApp({ logger: captured }));
    expect(res.status).toBe(200);
    expect(await ledgerRow(eventId)).toBeNull();
    expect(await subscriptionOf(first.me.tenant.id)).toEqual(before);
    expect(await auditCount(first.me.tenant.id, 'billing.webhook.conflict_skipped')).toBe(0);
    expect(logLine(output(), eventId, 50)).toMatchObject({ security: true, tenantId: null });
  });

  it('falls back to the customer id when exactly one workspace has it', async () => {
    const eventId = `evt_${randomUUID()}`;
    const paid = transactionEvent({
      eventId,
      occurredAt: new Date(),
      subscriptionId: null,
      customerId: sharedCustomer,
      periodEnd: new Date(Date.now() + 40 * 24 * 3600 * 1000),
    });
    expect((await postPaddle(paid, 'auto')).status).toBe(200);
    expect(await ledgerRow(eventId)).toMatchObject({ tenantId: first.me.tenant.id });
  });

  it('routes an unknown subscription of a unique customer, but keeps the live one', async () => {
    const eventId = `evt_${randomUUID()}`;
    const before = await subscriptionOf(first.me.tenant.id);
    const unknownSub = paddleEvent({
      eventId,
      eventType: 'subscription.canceled',
      status: 'canceled',
      subscriptionId: `sub_${randomUUID()}`,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.STARTER,
    });
    expect((await postPaddle(unknownSub, 'auto')).status).toBe(200);
    expect(await ledgerRow(eventId)).toMatchObject({ tenantId: first.me.tenant.id });
    expect(await subscriptionOf(first.me.tenant.id)).toEqual(before);
    expect(await auditCount(first.me.tenant.id, 'billing.webhook.conflict_skipped')).toBe(1);
  });

  it('still routes a known subscription whose stored signature no longer verifies', async () => {
    const eventId = `evt_${randomUUID()}`;
    // What renewals look like after JWT_ACCESS_SECRET is rotated.
    const renewal = paddleEvent({
      eventId,
      eventType: 'subscription.updated',
      subscriptionId: firstSub,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.STARTER,
      customData: { tenantId: first.me.tenant.id, tenantSig: 'a'.repeat(64) },
    });
    expect((await postPaddle(renewal, 'auto')).status).toBe(200);
    expect(await ledgerRow(eventId)).toMatchObject({ tenantId: first.me.tenant.id });
    // The customer still belongs to one workspace, so its portal opens.
    expect((await first.agent.post('/api/v1/billing/portal').send({})).status).toBe(200);
  });

  it('activates the second workspace of a shared customer from its signed link', async () => {
    const secondSub = `sub_${randomUUID()}`;
    const before = await subscriptionOf(first.me.tenant.id);
    const conflicts = await auditCount(first.me.tenant.id, 'billing.webhook.conflict_skipped');
    const paid = paddleEvent({
      eventType: 'subscription.activated',
      subscriptionId: secondSub,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
      customData: tenantLink.sign(second.me.tenant.id),
    });
    expect((await postPaddle(paid, 'auto')).status).toBe(200);
    expect(await subscriptionOf(second.me.tenant.id)).toMatchObject({
      status: 'ACTIVE',
      plan: 'BUSINESS_VIP',
      paddleSubscriptionId: secondSub,
      paddleCustomerId: sharedCustomer,
    });
    expect(await subscriptionOf(first.me.tenant.id)).toEqual(before);
    expect(await auditCount(first.me.tenant.id, 'billing.webhook.conflict_skipped')).toBe(
      conflicts,
    );
  });

  it('refuses the billing portal to every workspace that shares a Paddle customer', async () => {
    for (const shop of [first, second]) {
      const res = await shop.agent.post('/api/v1/billing/portal').send({});
      expect(res.status).toBe(409);
      expect(ErrorResponseSchema.parse(res.body).error.code).toBe('CONFLICT');
      expect(JSON.stringify(res.body)).not.toContain(sharedCustomer);
    }
  });

  it('prefers the known subscription id over a signed link to another workspace', async () => {
    const eventId = `evt_${randomUUID()}`;
    const updated = paddleEvent({
      eventId,
      eventType: 'subscription.updated',
      subscriptionId: firstSub,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.PRO,
      customData: tenantLink.sign(second.me.tenant.id),
    });
    expect((await postPaddle(updated, 'auto')).status).toBe(200);
    expect(await ledgerRow(eventId)).toMatchObject({ tenantId: first.me.tenant.id });
    expect((await subscriptionOf(first.me.tenant.id)).plan).toBe('PRO');
    expect((await subscriptionOf(second.me.tenant.id)).plan).toBe('BUSINESS_VIP');
  });

  it('never guesses between workspaces that share a customer: 500, logged, not recorded', async () => {
    const { logger: captured, output } = createCapturingLogger();
    const eventId = `evt_${randomUUID()}`;
    const before = [
      await subscriptionOf(first.me.tenant.id),
      await subscriptionOf(second.me.tenant.id),
    ];
    const ambiguous = paddleEvent({
      eventId,
      eventType: 'subscription.activated',
      subscriptionId: `sub_${randomUUID()}`,
      customerId: sharedCustomer,
      priceId: MOCK_PRICE_IDS.STARTER,
    });
    const res = await postPaddle(ambiguous, 'auto', buildTestApp({ logger: captured }));
    expect(res.status).toBe(500);
    expect(await ledgerRow(eventId)).toBeNull();
    expect([
      await subscriptionOf(first.me.tenant.id),
      await subscriptionOf(second.me.tenant.id),
    ]).toEqual(before);
    expect(logLine(output(), eventId, 50)).toMatchObject({
      eventType: 'subscription.activated',
      priceId: MOCK_PRICE_IDS.STARTER,
      tenantId: null,
    });
  });
});

describe('Paddle events with a retired price', () => {
  const retiredApp = buildTestApp();
  const ids = { subscriptionId: `sub_${randomUUID()}`, customerId: `ctm_${randomUUID()}` };
  let tenantId: string;

  beforeAll(async () => {
    tenantId = (await fixtures.registerOwner(retiredApp, 'paddle-retired')).me.tenant.id;
  });

  /** Puts the tenant back on an active VIP plan through a mapped price. */
  beforeEach(async () => {
    const active = paddleEvent({
      ...ids,
      eventType: 'subscription.updated',
      priceId: MOCK_PRICE_IDS.BUSINESS_VIP,
      customData: tenantLink.sign(tenantId),
    });
    expect((await postPaddle(active, 'auto')).status).toBe(200);
  });

  it.each([
    { eventType: 'subscription.canceled', status: 'canceled', expected: 'CANCELED' },
    { eventType: 'subscription.past_due', status: 'past_due', expected: 'PAST_DUE' },
    { eventType: 'subscription.paused', status: 'paused', expected: 'CANCELED' },
    { eventType: 'subscription.updated', status: 'past_due', expected: 'PAST_DUE' },
    { eventType: 'subscription.updated', status: 'canceled', expected: 'CANCELED' },
    { eventType: 'subscription.updated', status: 'paused', expected: 'CANCELED' },
  ] as const)(
    '$eventType ($status) applies the status, keeps the plan and is processed once',
    async ({ eventType, status, expected }) => {
      const { logger: captured, output } = createCapturingLogger();
      const loggedApp = buildTestApp({ logger: captured });
      const eventId = `evt_${randomUUID()}`;
      const priceId = `pri_${randomUUID()}`;
      const raw = paddleEvent({ ...ids, eventId, eventType, status, priceId });
      const audits = await auditCount(tenantId, 'billing.subscription.updated');

      expect((await postPaddle(raw, 'auto', loggedApp)).status).toBe(200);
      expect(await subscriptionOf(tenantId)).toMatchObject({
        status: expected,
        plan: 'BUSINESS_VIP',
      });
      expect(await ledgerRow(eventId)).toMatchObject({ tenantId });

      expect((await postPaddle(raw, 'auto', loggedApp)).status).toBe(200);
      expect(await auditCount(tenantId, 'billing.subscription.updated')).toBe(audits + 1);
      // One warning although the event was delivered twice.
      expect(logLine(output(), eventId, 40)).toMatchObject({ eventType, priceId, tenantId });
    },
  );

  it.each([
    { eventType: 'subscription.updated', status: 'active' },
    { eventType: 'subscription.updated', status: 'trialing' },
    { eventType: 'subscription.resumed', status: 'active' },
    { eventType: 'subscription.created', status: 'past_due' },
  ] as const)(
    '$eventType ($status) stays strict: 500 and nothing recorded',
    async ({ eventType, status }) => {
      const eventId = `evt_${randomUUID()}`;
      const before = await subscriptionOf(tenantId);
      const raw = paddleEvent({
        ...ids,
        eventId,
        eventType,
        status,
        priceId: `pri_${randomUUID()}`,
      });
      expect((await postPaddle(raw, 'auto')).status).toBe(500);
      expect(await ledgerRow(eventId)).toBeNull();
      expect(await subscriptionOf(tenantId)).toEqual(before);
    },
  );
});

describe('Billing API (mock mode) & RBAC', () => {
  let shop: Owner;
  let agent: Awaited<ReturnType<TestFixtures['addMemberAndLogin']>>;
  let admin: Awaited<ReturnType<TestFixtures['addMemberAndLogin']>>;

  beforeAll(async () => {
    shop = await fixtures.registerOwner(app, 'billing-shop');
    agent = await fixtures.addMemberAndLogin(app, shop.me.tenant.id, 'AGENT', 'billing-agent');
    admin = await fixtures.addMemberAndLogin(app, shop.me.tenant.id, 'ADMIN', 'billing-admin');
  });

  it('a new workspace is on a 7-day PRO trial; all roles can read billing', async () => {
    const billing = await getBilling(agent.agent);
    expect(billing).toMatchObject({
      plan: 'PRO',
      status: 'TRIALING',
      cancelAtPeriodEnd: false,
      aiPausedReason: null,
      hasPaddleSubscription: false,
      usage: { aiRepliesUsed: 0, aiRepliesLimit: 4_000, voiceRepliesUsed: 0, voiceRepliesLimit: 0 },
    });
    expect(billing.plans.map((p) => [p.id, p.priceUsd])).toEqual([
      ['STARTER', 79],
      ['PRO', 99],
      ['BUSINESS_VIP', 149],
    ]);
    const trialMs = Date.parse(billing.trialEndsAt ?? '') - Date.now();
    expect(trialMs).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect(trialMs).toBeLessThanOrEqual(7 * 24 * 3600 * 1000);
  });

  it('AGENT gets 403 on checkout, portal and cancel', async () => {
    for (const path of ['checkout', 'portal', 'cancel']) {
      const res = await agent.agent.post(`/api/v1/billing/${path}`).send({ plan: 'STARTER' });
      expect(res.status).toBe(403);
      expect(ErrorResponseSchema.parse(res.body).error.code).toBe('FORBIDDEN');
    }
  });

  it('portal and cancel return 409 before any paid subscription exists', async () => {
    expect((await shop.agent.post('/api/v1/billing/portal').send({})).status).toBe(409);
    expect((await shop.agent.post('/api/v1/billing/cancel').send({})).status).toBe(409);
  });

  it('validates the requested plan', async () => {
    const res = await shop.agent.post('/api/v1/billing/checkout').send({ plan: 'GOLD' });
    expect(res.status).toBe(400);
  });

  it('OWNER checkout in mock mode switches instantly via a signed event (kind: updated)', async () => {
    const res = await shop.agent.post('/api/v1/billing/checkout').send({ plan: 'BUSINESS_VIP' });
    expect(res.status).toBe(200);
    const body = CheckoutResponseSchema.parse(res.body);
    if (body.kind !== 'updated') throw new Error('expected kind=updated in mock mode');
    expect(body.billing).toMatchObject({
      plan: 'BUSINESS_VIP',
      status: 'ACTIVE',
      hasPaddleSubscription: true,
      trialEndsAt: null,
    });
    expect(await auditCount(shop.me.tenant.id, 'billing.subscription.updated')).toBe(1);
    expect(await auditCount(shop.me.tenant.id, 'billing.checkout.requested')).toBe(1);
  });

  it('ADMIN switches plan in place on the existing subscription (no second subscription)', async () => {
    const before = await subscriptionOf(shop.me.tenant.id);
    const res = await admin.agent.post('/api/v1/billing/checkout').send({ plan: 'STARTER' });
    expect(res.status).toBe(200);
    const body = CheckoutResponseSchema.parse(res.body);
    expect(body).toMatchObject({ kind: 'updated', billing: { plan: 'STARTER', status: 'ACTIVE' } });
    const after = await subscriptionOf(shop.me.tenant.id);
    expect(after.paddleSubscriptionId).toBe(before.paddleSubscriptionId);
  });

  it('portal returns no external URL in mock mode', async () => {
    const res = await shop.agent.post('/api/v1/billing/portal').send({});
    expect(res.status).toBe(200);
    expect(PortalResponseSchema.parse(res.body)).toEqual({ url: null });
  });

  it('ADMIN schedules cancellation at period end (audited)', async () => {
    const res = await admin.agent.post('/api/v1/billing/cancel').send({});
    expect(res.status).toBe(200);
    const billing = BillingSummaryResponseSchema.parse((res.body as { billing: unknown }).billing);
    expect(billing).toMatchObject({ cancelAtPeriodEnd: true, status: 'ACTIVE' });
    expect(await auditCount(shop.me.tenant.id, 'billing.subscription.cancel_scheduled')).toBe(1);
  });

  it('dashboard summary and billing report the same plan and usage', async () => {
    const dash = await shop.agent.get('/api/v1/dashboard/summary');
    expect(dash.status).toBe(200);
    const summary = DashboardSummaryResponseSchema.parse(dash.body);
    const billing = await getBilling(shop.agent);
    expect(summary.usage).toMatchObject({
      planTier: billing.plan,
      messagesUsedThisMonth: billing.usage.aiRepliesUsed,
      messagesLimit: billing.usage.aiRepliesLimit,
      voiceRepliesUsedThisMonth: billing.usage.voiceRepliesUsed,
      voiceRepliesLimit: billing.usage.voiceRepliesLimit,
    });
    expect(summary.subscription).toMatchObject({
      status: billing.status,
      cancelAtPeriodEnd: true,
      aiPausedReason: null,
    });
  });
});

describe('claimQuotaAlert (once per period, NULL-safe)', () => {
  it('the first claim from NULL wins, a repeat in the same period loses, a new period wins', async () => {
    const tenantId = other.me.tenant.id;
    expect(await subscriptionOf(tenantId)).toMatchObject({
      quotaAlert80Period: null,
      quotaAlert100Period: null,
    });
    const claim = (level: '80' | '100', period: string) =>
      withTenantContext(tenantId, (tx) => claimQuotaAlert(tx, tenantId, level, period));
    expect(await claim('80', '2026-11')).toBe(true);
    expect(await claim('80', '2026-11')).toBe(false);
    // Levels are independent.
    expect(await claim('100', '2026-11')).toBe(true);
    expect(await claim('100', '2026-11')).toBe(false);
    expect(await claim('80', '2026-12')).toBe(true);
    expect(await subscriptionOf(tenantId)).toMatchObject({
      quotaAlert80Period: '2026-12',
      quotaAlert100Period: '2026-11',
    });
    // Concurrent claims for a fresh period: exactly one winner.
    const results = await Promise.all(Array.from({ length: 5 }, () => claim('100', '2027-01')));
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe('Metering E2E (debounce worker)', () => {
  let shop: Owner;

  beforeAll(async () => {
    shop = await fixtures.registerOwner(app, 'billing-meter');
    await connectWhatsApp(shop);
    await setSubscription(shop.me.tenant.id, { plan: 'STARTER', status: 'ACTIVE' });
  });

  it('sends the 80 % alert once, then pauses AI at 100 % and alerts once — messages stay in the Inbox', async () => {
    const tenantId = shop.me.tenant.id;
    // First live reply creates the conversation (1 billable reply).
    expect((await customerSays(shop, 1, 'Hello')).map((o) => o.status)).toEqual(['sent']);
    await seedAiReplies(tenantId, 1_199); // 1_200 / 1_500 = 80 %

    expect((await customerSays(shop, 1, 'What are your prices?')).map((o) => o.status)).toEqual([
      'sent',
    ]);
    expect(quotaEmails(shop.email, '80')).toHaveLength(1);
    expect((await customerSays(shop, 1, 'And on Sunday?')).map((o) => o.status)).toEqual(['sent']);
    expect(quotaEmails(shop.email, '80')).toHaveLength(1);

    const used = (await getBilling(shop.agent)).usage.aiRepliesUsed;
    await seedAiReplies(tenantId, 1_500 - used); // exactly at the limit

    const sentBefore = meta.sentMessages.length;
    expect((await customerSays(shop, 2, 'Are you open today?')).map((o) => o.status)).toEqual([
      'quota_exhausted',
    ]);
    expect((await customerSays(shop, 2, 'Hello??')).map((o) => o.status)).toEqual([
      'quota_exhausted',
    ]);
    // No AI message went out; the 100 % alert was sent exactly once.
    expect(meta.sentMessages.length).toBe(sentBefore);
    expect(quotaEmails(shop.email, '100')).toHaveLength(1);
    const billingUrlLine = quotaEmails(shop.email, '100')[0]?.text ?? '';
    expect(billingUrlLine).toContain('http://localhost:3000/billing');

    // Customer messages are kept for humans, and a human can still reply.
    const thread = await withTenantContext(tenantId, (tx) =>
      tx.conversation.findFirstOrThrow({
        where: { tenantId, isSandbox: false, contact: { externalUserId: { endsWith: '2' } } },
        select: {
          id: true,
          mode: true,
          messages: { select: { senderType: true, body: true }, orderBy: { createdAt: 'asc' } },
        },
      }),
    );
    expect(thread.messages).toEqual([
      { senderType: 'CUSTOMER', body: 'Are you open today?' },
      { senderType: 'CUSTOMER', body: 'Hello??' },
    ]);
    const human = await shop.agent
      .post(`/api/v1/inbox/conversations/${thread.id}/messages`)
      .send({ body: 'Yes, we are open until 8pm!' });
    expect(human.status).toBe(201);

    expect(await auditCount(tenantId, 'conversation.ai_reply.paused')).toBe(2);
    const billing = await getBilling(shop.agent);
    expect(billing.aiPausedReason).toBe('quota_exceeded');
    expect((await subscriptionOf(tenantId)).quotaAlert100Period).toBe(usagePeriodKey(new Date()));
  });

  it('pauses AI replies (without quota emails) when the subscription is not active', async () => {
    const tenantId = shop.me.tenant.id;
    await setSubscription(tenantId, { plan: 'BUSINESS_VIP', status: 'CANCELED' });
    const before = mail.deliveries.length;
    expect((await customerSays(shop, 3, 'Hi')).map((o) => o.status)).toEqual([
      'subscription_inactive',
    ]);
    expect(mail.deliveries.length).toBe(before);
    await withTenantContext(tenantId, (tx) =>
      tx.subscription.update({
        where: { tenantId },
        data: { status: 'TRIALING', trialEndsAt: new Date(Date.now() - 1000) },
      }),
    );
    expect((await customerSays(shop, 3, 'Hello?')).map((o) => o.status)).toEqual([
      'subscription_inactive',
    ]);
    expect((await getBilling(shop.agent)).status).toBe('EXPIRED');
  });
});

describe('VIP voice metering (debounce worker)', () => {
  let shop: Owner;

  beforeAll(async () => {
    shop = await fixtures.registerOwner(app, 'billing-voice');
    await connectWhatsApp(shop);
    const res = await shop.agent
      .patch('/api/v1/ai-config')
      .send({ voiceReplyEnabled: true, voiceId: 'nova' });
    expect(res.status).toBe(200);
  });

  it('PRO skips live voice replies; VIP sends them until the 500 cap', async () => {
    const tenantId = shop.me.tenant.id;
    await setSubscription(tenantId, { plan: 'PRO', status: 'ACTIVE' });
    const pro = await customerSays(shop, 1, 'Hello, what time do you open tomorrow?');
    expect(pro).toEqual([expect.objectContaining({ status: 'sent', voice: false })]);

    await setSubscription(tenantId, { plan: 'BUSINESS_VIP', status: 'ACTIVE' });
    const vip = await customerSays(shop, 1, 'Great, and what time do you close tomorrow?');
    expect(vip).toEqual([expect.objectContaining({ status: 'sent', voice: true })]);

    const voiceUsed = (await getBilling(shop.agent)).usage.voiceRepliesUsed;
    expect(voiceUsed).toBe(1);
    await seedAiReplies(tenantId, 500 - voiceUsed, true);
    const capped = await customerSays(shop, 1, 'Thanks, and do you have parking nearby?');
    expect(capped).toEqual([expect.objectContaining({ status: 'sent', voice: false })]);
    expect((await getBilling(shop.agent)).usage).toMatchObject({
      voiceRepliesUsed: 500,
      voiceRepliesLimit: 500,
    });
  });
});

describe('POST /api/v1/feedback', () => {
  it('emails the business name, user email and message to FEEDBACK_TO_EMAIL and audits without the text', async () => {
    const message = 'Please add Telegram support — our clients ask for it every day!';
    const res = await other.agent
      .post('/api/v1/feedback')
      .send({ message: `  ${message}  `, page: '/inbox' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true });
    const email = mail.deliveries.filter((d) => d.to === TEST_FEEDBACK_EMAIL).at(-1);
    expect(email).toBeDefined();
    expect(email?.subject).toContain('Test billing-b');
    expect(email?.text).toContain('Test billing-b');
    expect(email?.text).toContain(other.email);
    expect(email?.text).toContain('OWNER');
    expect(email?.text).toContain('Page: /inbox');
    expect(email?.text).toContain(message);

    const audit = await withTenantContext(other.me.tenant.id, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { tenantId: other.me.tenant.id, action: 'feedback.submitted' },
        select: { metadata: true, actorUserId: true },
      }),
    );
    expect(audit).toEqual({
      metadata: { length: message.length, page: '/inbox' },
      actorUserId: other.me.user.id,
    });
    expect(JSON.stringify(audit)).not.toContain('Telegram');
  });

  it('rejects too short / too long input with 400 (not counted against the limit)', async () => {
    for (const message of ['hey', '    ab   ', 'x'.repeat(2001)]) {
      const res = await other.agent.post('/api/v1/feedback').send({ message });
      expect(res.status).toBe(400);
      expect(ErrorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('allows every role and enforces 5 per hour per user (429)', async () => {
    const shop = await fixtures.registerOwner(app, 'billing-feedback');
    const agent = await fixtures.addMemberAndLogin(app, shop.me.tenant.id, 'AGENT', 'fb-agent');
    for (let i = 0; i < 5; i += 1) {
      const res = await agent.agent
        .post('/api/v1/feedback')
        .send({ message: `Idea number ${String(i)}` });
      expect(res.status).toBe(201);
    }
    const limited = await agent.agent.post('/api/v1/feedback').send({ message: 'One more idea' });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    // Another user of the same workspace has their own budget.
    const owner2 = await shop.agent.post('/api/v1/feedback').send({ message: 'Owner idea here' });
    expect(owner2.status).toBe(201);
  });

  it('requires authentication and returns 503 when the email provider fails', async () => {
    expect(
      (await request(app).post('/api/v1/feedback').send({ message: 'Anonymous idea' })).status,
    ).toBe(401);
    mail.failNext(1);
    const res = await owner.agent.post('/api/v1/feedback').send({ message: 'Will this fail?' });
    expect(res.status).toBe(503);
  });
});
