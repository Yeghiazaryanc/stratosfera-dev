import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  ErrorResponseSchema,
  KnowledgeSourceSchema,
  PresignUploadResponseSchema,
  SandboxConversationSchema,
  type SubscriptionStatus,
} from '@stratosfera/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppDeps } from '../app';
import { createLogger } from '../lib/logger';
import { DEFAULT_RATE_LIMITS, type RateLimiter, createRedisRateLimiter } from '../lib/rate-limiter';
import {
  RATE_LIMIT_COMMAND_TIMEOUT_MS,
  closeRedis,
  createRateLimitRedisClient,
  createRedisClient,
} from '../lib/redis';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { MockMediaProvider } from '../modules/ai/mock-media-provider';
import { MockLlmProvider } from '../modules/ai/mock-provider';
import { MockBillingProvider } from '../modules/billing/mock-billing-provider';
import type { UrlFetcher } from '../modules/knowledge/url-fetcher';
import { createStallingProxy } from './helpers/stalling-proxy';
import {
  TestFixtures,
  buildTestApp,
  createFakeWebFetcher,
  createMemoryRateLimiter,
  createTestStorage,
  testFileParser,
} from './helpers/test-app';

const REDIS_URL = z.string().parse(process.env.REDIS_URL);
const silent = createLogger({ level: 'silent' });
const prefix = `rl-tenant-${randomUUID()}`;
const admin = createRedisClient(REDIS_URL, silent);
const limiterClient = createRateLimitRedisClient(REDIS_URL, silent);
const limiter = createRedisRateLimiter(limiterClient, prefix);
const fixtures = new TestFixtures();

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-body-for-tests'),
]);
const PAGE = 'https://aura-beauty.example/prices';
const pages = {
  [PAGE]: { body: '<html><body><p>Balayage 25 000 AMD, 3 hours.</p></body></html>' },
};

/** Production limits, except the 5-minute message limit where a test sends many. */
function limitedApp(overrides: Partial<AppDeps> = {}) {
  return buildTestApp({
    rateLimiter: limiter,
    rateLimits: { sandboxMessages: { limit: 1_000, windowSec: 300 } },
    objectStorage: createTestStorage(),
    urlFetcher: createFakeWebFetcher(pages),
    ...overrides,
  });
}

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Rule = keyof typeof DEFAULT_RATE_LIMITS;

/** Uses up `count` hits of a tenant's bucket without going through the API. */
async function use(bucket: string, tenantId: string, rule: Rule, count: number): Promise<void> {
  const { limit, windowSec } = DEFAULT_RATE_LIMITS[rule];
  for (let i = 0; i < count; i += 1) await limiter.hit(`${bucket}:${tenantId}`, limit, windowSec);
}

const countOf = async (bucket: string, tenantId: string) =>
  Number((await admin.get(`${prefix}:${bucket}:${tenantId}`)) ?? 0);

function setSubscription(
  tenantId: string,
  data: { status: SubscriptionStatus; trialEndsAt?: Date | null },
) {
  return withTenantContext(tenantId, (tx) => tx.subscription.update({ where: { tenantId }, data }));
}

async function newConversation(owner: Owner): Promise<string> {
  const res = await owner.agent.post('/api/v1/sandbox/conversations').expect(201);
  return SandboxConversationSchema.parse(res.body).id;
}

const chat = (owner: Owner, conversationId: string) =>
  owner.agent
    .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
    .send({ body: 'Hello', contentType: 'TEXT' });

const photo = (owner: Owner, conversationId: string) =>
  owner.agent
    .post(`/api/v1/sandbox/conversations/${conversationId}/media`)
    .attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });

const faq = (owner: Owner) =>
  owner.agent
    .post('/api/v1/knowledge/sources/faq')
    .send({ title: 'Parking', type: 'FAQ', content: 'Q: Parking?\nA: Yes.' });

const TEXT = Buffer.from('Parking is free.');
const presign = (owner: Owner) =>
  owner.agent.post('/api/v1/knowledge/sources/presign').send({
    title: 'Handbook',
    fileName: 'handbook.txt',
    contentType: 'text/plain',
    sizeBytes: TEXT.length,
  });

const importServices = (owner: Owner) =>
  owner.agent
    .post('/api/v1/services/import')
    .field('mode', 'merge')
    .attach('file', Buffer.from('Service,Price,Duration\nCut,5000,30\n'), {
      filename: 'services.csv',
      contentType: 'text/csv',
    });

const codeOf = (res: { body: unknown }) => ErrorResponseSchema.parse(res.body).error.code;

beforeAll(async () => {
  await vi.waitFor(() => {
    expect([admin.status, limiterClient.status]).toEqual(['ready', 'ready']);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  const keys = await admin.keys(`${prefix}:*`);
  if (keys.length > 0) await admin.del(...keys);
  await closeRedis(admin);
  await closeRedis(limiterClient);
  await fixtures.cleanup();
});

describe('sandbox plan check', () => {
  const llm = new MockLlmProvider();
  const media = new MockMediaProvider();
  const app = limitedApp({ llmProvider: llm, mediaProvider: media });

  it('needs a running trial or an active plan, also when the trial ends mid-session', async () => {
    const owner = await fixtures.registerOwner(app, 'plan-check');
    const tenantId = owner.me.tenant.id;
    const id = await newConversation(owner);
    await chat(owner, id).expect(200); // trial

    const generate = vi.spyOn(llm, 'generateReply');
    const analyze = vi.spyOn(media, 'analyzeImage');
    const past = new Date(Date.now() - 1_000);
    const used = await countOf('sandbox-day', tenantId);
    for (const state of [
      { status: 'TRIALING', trialEndsAt: past },
      { status: 'PAST_DUE', trialEndsAt: null },
      { status: 'CANCELED', trialEndsAt: null },
      { status: 'EXPIRED', trialEndsAt: null },
    ] as const) {
      await setSubscription(tenantId, state);
      for (const res of [await chat(owner, id), await photo(owner, id)]) {
        expect(res.status).toBe(402);
        expect(codeOf(res)).toBe('SUBSCRIPTION_REQUIRED');
      }
    }
    expect(generate).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(await countOf('sandbox-day', tenantId)).toBe(used);
    // Preparing the knowledge base stays possible without a plan.
    await faq(owner).expect(202);

    await setSubscription(tenantId, { status: 'ACTIVE', trialEndsAt: null });
    await chat(owner, id).expect(200);
  });
});

describe('sandbox daily cap', () => {
  const app = limitedApp();

  it('lets exactly 100 of 101 parallel hits pass', async () => {
    const { limit, windowSec } = DEFAULT_RATE_LIMITS.sandboxDayTrial;
    const key = `sandbox-day:${randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 101 }, () => limiter.hit(key, limit, windowSec)),
    );
    expect(limit).toBe(100);
    expect(results.filter((r) => r.allowed)).toHaveLength(100);
  });

  it('is shared by parallel requests, survives "New session", and an upgrade raises it at once', async () => {
    const owner = await fixtures.registerOwner(app, 'day-cap');
    const other = await fixtures.registerOwner(app, 'day-cap-other');
    const tenantId = owner.me.tenant.id;
    const id = await newConversation(owner);
    await use('sandbox-day', tenantId, 'sandboxDayTrial', 96);
    const statuses = (await Promise.all(Array.from({ length: 8 }, () => chat(owner, id)))).map(
      (r) => r.status,
    );
    expect(statuses.filter((s) => s === 200)).toHaveLength(4);
    expect(statuses.filter((s) => s === 429)).toHaveLength(4);

    // Deleting the session and its messages does not reset the count.
    await owner.agent.delete(`/api/v1/sandbox/conversations/${id}`).expect(204);
    const next = await newConversation(owner);
    const blocked = await chat(owner, next);
    expect(blocked.status).toBe(429);
    expect(codeOf(blocked)).toBe('RATE_LIMITED');

    await chat(other, await newConversation(other)).expect(200);

    await setSubscription(tenantId, { status: 'ACTIVE', trialEndsAt: null });
    await chat(owner, next).expect(200);
    await use('sandbox-day', tenantId, 'sandboxDayPaid', 500);
    expect((await chat(owner, next)).status).toBe(429);
  });

  it('never extends the window, and Retry-After is the time that is left', async () => {
    const owner = await fixtures.registerOwner(app, 'day-ttl');
    const id = await newConversation(owner);
    const key = `${prefix}:sandbox-day:${owner.me.tenant.id}`;
    await use('sandbox-day', owner.me.tenant.id, 'sandboxDayTrial', 100);
    await admin.expire(key, 50);
    const res = await chat(owner, id);
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(50);
    expect(await admin.ttl(key)).toBeLessThanOrEqual(50);
  });
});

describe('per-tenant limits with the production numbers', () => {
  const embeddings = new MockEmbeddingProvider();
  const app = limitedApp({ embeddingProvider: embeddings });
  const anyId = randomUUID();

  const cases: {
    name: string;
    bucket: string;
    rule: Rule;
    limit: number;
    send: (owner: Owner) => PromiseLike<{ status: number; body: unknown }>;
  }[] = [
    { name: 'FAQ', bucket: 'kb-index', rule: 'knowledgeIndex', limit: 20, send: faq },
    { name: 'presign', bucket: 'kb-index', rule: 'knowledgeIndex', limit: 20, send: presign },
    {
      name: 're-index',
      bucket: 'kb-index-day',
      rule: 'knowledgeIndexDay',
      limit: 100,
      send: (o) => o.agent.post(`/api/v1/knowledge/sources/${anyId}/reindex`),
    },
    {
      name: 'website import',
      bucket: 'kb-index',
      rule: 'knowledgeIndex',
      limit: 20,
      send: (o) => o.agent.post('/api/v1/knowledge/url').send({ url: PAGE }),
    },
    {
      name: 'document save',
      bucket: 'kb-edit',
      rule: 'knowledgeEdit',
      limit: 60,
      send: (o) => o.agent.put(`/api/v1/knowledge/sources/${anyId}/document`).send({}),
    },
    {
      name: 'line toggle',
      bucket: 'kb-edit-day',
      rule: 'knowledgeEditDay',
      limit: 300,
      send: (o) =>
        o.agent.patch(`/api/v1/knowledge/sources/${anyId}/lines/x`).send({ enabled: true }),
    },
    {
      name: 'template apply',
      bucket: 'template-apply',
      rule: 'templateApply',
      limit: 10,
      send: (o) => o.agent.post('/api/v1/templates/dental/apply').send({ mode: 'merge' }),
    },
    {
      name: 'checkout',
      bucket: 'billing-checkout',
      rule: 'billingCheckout',
      limit: 10,
      send: (o) => o.agent.post('/api/v1/billing/checkout').send({ plan: 'PRO' }),
    },
    {
      name: 'sandbox photo',
      bucket: 'sandbox-media',
      rule: 'sandboxMedia',
      limit: 10,
      send: async (o) => photo(o, await newConversation(o)),
    },
  ];

  it.each(cases)('$name: 429 after $limit in $bucket', async ({ bucket, rule, limit, send }) => {
    expect(DEFAULT_RATE_LIMITS[rule].limit).toBe(limit);
    const owner = await fixtures.registerOwner(app, 'cap');
    const embed = vi.spyOn(embeddings, 'embed');
    await use(bucket, owner.me.tenant.id, rule, limit - 1);
    expect((await send(owner)).status).not.toBe(429);
    embed.mockClear();
    const res = await send(owner);
    expect(res.status).toBe(429);
    expect(codeOf(res)).toBe('RATE_LIMITED');
    expect(embed).not.toHaveBeenCalled();
  });

  it('sets a TTL on every key', async () => {
    const keys = await admin.keys(`${prefix}:*`);
    const buckets = new Set(keys.map((k) => k.split(':')[1]));
    for (const { bucket } of cases) expect(buckets).toContain(bucket);
    for (const key of keys) expect(await admin.ttl(key)).toBeGreaterThan(0);
  });

  it('charges an upload at presign, the first confirm is free, a repeat after FAILED is not', async () => {
    const owner = await fixtures.registerOwner(app, 'upload-charge');
    const tenantId = owner.me.tenant.id;
    const { source, upload } = PresignUploadResponseSchema.parse(
      (await presign(owner).expect(201)).body,
    );
    await owner.agent.put(upload.url).set(upload.headers).send(TEXT).expect(200);
    const confirm = () => owner.agent.post(`/api/v1/knowledge/sources/${source.id}/confirm-upload`);
    expect(await countOf('kb-index', tenantId)).toBe(1);

    // Even at the cap, an upload that was already paid for can be confirmed.
    await use('kb-index', tenantId, 'knowledgeIndex', 19);
    await confirm().expect(202);
    expect(await countOf('kb-index', tenantId)).toBe(20);

    await withTenantContext(tenantId, (tx) =>
      tx.knowledgeSource.update({ where: { id: source.id }, data: { status: 'FAILED' } }),
    );
    await confirm().expect(429);
    await admin.del(`${prefix}:kb-index:${tenantId}`);
    const again = await confirm();
    expect(again.status).toBe(202);
    expect(KnowledgeSourceSchema.parse(again.body).status).toBe('PENDING');
    expect(await countOf('kb-index', tenantId)).toBe(1);
  });
});

describe('imports share two parser places per tenant', () => {
  it('a third import gets 429 while another workspace goes on', async () => {
    const waiting: (() => void)[] = [];
    const real = createFakeWebFetcher(pages);
    let hold = true;
    const urlFetcher: UrlFetcher = {
      async fetchPage(url) {
        if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
        return real.fetchPage(url);
      },
    };
    const app = limitedApp({ urlFetcher });
    const a = await fixtures.registerOwner(app, 'import-a');
    const b = await fixtures.registerOwner(app, 'import-b');
    const importUrl = (owner: Owner) =>
      owner.agent
        .post('/api/v1/knowledge/url')
        .send({ url: PAGE })
        .then((res) => res.status);
    const running = [importUrl(a), importUrl(a)];
    await vi.waitFor(() => {
      expect(waiting).toHaveLength(2);
    });
    const refused = await importServices(a);
    expect(refused.status).toBe(429);
    expect(refused.headers['retry-after']).toBe('5');
    hold = false;
    expect(await importUrl(a)).toBe(429);
    await importServices(b).expect(200);
    expect(await importUrl(b)).toBe(202);
    for (const go of waiting) go();
    expect(await Promise.all(running)).toEqual([202, 202]);
    await importServices(a).expect(200);
  });
});

describe('Redis outage: every limited route fails closed', () => {
  it('stalled, then stopped: 503 in about a second and no paid or heavy call', async () => {
    const proxy = await createStallingProxy(REDIS_URL);
    const client = createRateLimitRedisClient(proxy.url, silent);
    // Healthy limiter while the workspace is prepared, then the broken Redis.
    let current: RateLimiter = createMemoryRateLimiter();
    const llm = new MockLlmProvider();
    const media = new MockMediaProvider();
    const embeddings = new MockEmbeddingProvider();
    const urlFetcher = createFakeWebFetcher(pages);
    const app = buildTestApp({
      rateLimiter: { hit: (...args) => current.hit(...args) },
      llmProvider: llm,
      mediaProvider: media,
      embeddingProvider: embeddings,
      objectStorage: createTestStorage(),
      urlFetcher,
    });
    try {
      await vi.waitFor(() => {
        expect(client.status).toBe('ready');
      });
      const owner = await fixtures.registerOwner(app, 'redis-down');
      const id = await newConversation(owner);
      const failed = KnowledgeSourceSchema.parse((await faq(owner).expect(202)).body);
      const calls = [
        vi.spyOn(llm, 'generateReply'),
        vi.spyOn(media, 'analyzeImage'),
        vi.spyOn(embeddings, 'embed'),
        vi.spyOn(urlFetcher, 'fetchPage'),
        vi.spyOn(testFileParser, 'parse'),
        vi.spyOn(MockBillingProvider.prototype, 'checkout'),
      ];
      const routes: ((o: Owner) => PromiseLike<{ status: number; body: unknown }>)[] = [
        (o) => chat(o, id),
        (o) => photo(o, id),
        faq,
        presign,
        importServices,
        (o) => o.agent.post('/api/v1/knowledge/url').send({ url: PAGE }),
        (o) => o.agent.post(`/api/v1/knowledge/sources/${failed.id}/reindex`),
        (o) => o.agent.put(`/api/v1/knowledge/sources/${failed.id}/document`).send({}),
        (o) =>
          o.agent.patch(`/api/v1/knowledge/sources/${failed.id}/lines/x`).send({ enabled: true }),
        (o) => o.agent.post('/api/v1/templates/dental/apply').send({ mode: 'merge' }),
        (o) => o.agent.post('/api/v1/billing/checkout').send({ plan: 'PRO' }),
      ];
      const expectClosed = async () => {
        for (const send of routes) {
          const startedAt = Date.now();
          const res = await send(owner);
          expect(res.status).toBe(503);
          expect(codeOf(res)).toBe('SERVICE_UNAVAILABLE');
          expect(Date.now() - startedAt).toBeLessThan(RATE_LIMIT_COMMAND_TIMEOUT_MS + 1_000);
        }
      };
      current = createRedisRateLimiter(client, prefix);
      proxy.stall();
      await expectClosed();
      await proxy.stop();
      await expectClosed();
      for (const call of calls) expect(call).not.toHaveBeenCalled();
    } finally {
      client.disconnect();
      await proxy.stop();
    }
  }, 60_000);
});
