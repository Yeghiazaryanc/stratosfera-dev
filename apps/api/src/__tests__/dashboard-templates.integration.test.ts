import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  AiConfigResponseSchema,
  ApplyTemplateResponseSchema,
  DEFAULT_AI_LANGUAGES,
  DashboardSummaryResponseSchema,
  ErrorResponseSchema,
  INDUSTRY_TEMPLATES,
  INDUSTRY_TEMPLATE_SLUGS,
  IndustryTemplateListResponseSchema,
  KnowledgeSearchResponseSchema,
  PLAN_TIERS,
  SUPPORTED_AI_LANGUAGES,
  TRIAL_PLAN_TIER,
  starterPriceMinor,
  templateFaqTitle,
} from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestFixtures, buildTestApp } from './helpers/test-app';

const app = buildTestApp();
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Member = Awaited<ReturnType<TestFixtures['addMemberAndLogin']>>;

let ownerA: Owner;
let agentA: Member;
let ownerB: Owner;
let ownerC: Owner;
let ownerUsd: Owner;

const DENTAL = INDUSTRY_TEMPLATES['dental-clinic'];

async function summary(owner: { agent: Owner['agent'] }) {
  const res = await owner.agent.get('/api/v1/dashboard/summary');
  expect(res.status).toBe(200);
  return DashboardSummaryResponseSchema.parse(res.body);
}

function apply(owner: Owner, slug: string, mode: 'merge' | 'replace', locale?: 'en' | 'hy') {
  return owner.agent
    .post(`/api/v1/templates/${slug}/apply`)
    .send({ mode, ...(locale !== undefined && { locale }) });
}

async function activeServiceNames(tenantId: string): Promise<string[]> {
  const rows = await withTenantContext(tenantId, (tx) =>
    tx.service.findMany({ where: { tenantId, isActive: true }, select: { name: true } }),
  );
  return rows.map((r) => r.name);
}

/** Inserts a CONFIRMED booking directly (own resource per row, so times never collide). */
async function insertBooking(
  tenantId: string,
  opts: { serviceId?: string; afterHours: boolean; valueMinor: number; dayOffset: number },
): Promise<void> {
  await withTenantContext(tenantId, async (tx) => {
    const contact = await tx.contact.create({
      data: { tenantId, channelType: 'SANDBOX', externalUserId: randomUUID() },
    });
    const resource = await tx.bookingResource.create({
      data: { tenantId, name: `Chair ${randomUUID()}` },
    });
    const startAt = new Date(Date.now() + (opts.dayOffset + 1) * 3_600_000);
    await tx.booking.create({
      data: {
        tenantId,
        contactId: contact.id,
        resourceId: resource.id,
        serviceId: opts.serviceId ?? null,
        status: 'CONFIRMED',
        startAt,
        endAt: new Date(startAt.getTime() + 30 * 60_000),
        estimatedValueMinor: opts.valueMinor,
        currency: 'AMD',
        isAfterHoursBooking: opts.afterHours,
        idempotencyKey: randomUUID(),
      },
    });
  });
}

beforeAll(async () => {
  ownerA = await fixtures.registerOwner(app, 'dash-a');
  agentA = await fixtures.addMemberAndLogin(app, ownerA.me.tenant.id, 'AGENT', 'dash-agent');
  ownerB = await fixtures.registerOwner(app, 'dash-b');
  ownerC = await fixtures.registerOwner(app, 'dash-c');
  ownerUsd = await fixtures.registerOwner(app, 'dash-usd');
  const tenantUsd = ownerUsd.me.tenant.id;
  await withTenantContext(tenantUsd, (tx) =>
    tx.tenant.update({ where: { id: tenantUsd }, data: { currency: 'USD' } }),
  );
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('GET /api/v1/dashboard/summary', () => {
  it('enables all 9 advertised AI languages for a fresh workspace', async () => {
    const res = await ownerC.agent.get('/api/v1/ai-config').expect(200);
    expect(AiConfigResponseSchema.parse(res.body).config.supportedLanguages).toEqual([
      ...DEFAULT_AI_LANGUAGES,
    ]);
  });

  it('returns a clean zero state for a fresh workspace', async () => {
    const s = await summary(ownerA);
    expect(s).toMatchObject({
      aiActive: true,
      servicesCount: 0,
      averageServicePriceMinor: null,
      knowledgeSourcesReady: 0,
      knowledgeChunksCount: 0,
      sandboxSessionsCount: 0,
      sandboxMessagesCount: 0,
      bookings: { totalThisMonth: 0, afterHoursThisMonth: 0, estimatedRevenueMinor: 0 },
      usage: {
        messagesUsedThisMonth: 0,
        planTier: TRIAL_PLAN_TIER,
        messagesLimit: PLAN_TIERS[TRIAL_PLAN_TIER].aiRepliesPerMonth,
        voiceRepliesUsedThisMonth: 0,
        voiceRepliesLimit: 0,
      },
      subscription: {
        status: 'TRIALING',
        cancelAtPeriodEnd: false,
        aiPausedReason: null,
      },
      channels: {
        googleCalendarConnected: false,
        whatsappConnected: false,
        instagramConnected: false,
      },
      onboarding: {
        hasAiConfig: false,
        hasServices: false,
        hasKnowledge: false,
        hasTestedSandbox: false,
      },
    });
  });

  it('is readable by AGENT', async () => {
    await summary(agentA);
  });

  it('counts real tenant data and never leaks another tenant’s counts (RLS)', async () => {
    const tenantB = ownerB.me.tenant.id;
    await ownerB.agent
      .post('/api/v1/services')
      .send({ name: 'Cut', durationMinutes: 30, priceMinor: 10_000, currency: 'AMD' })
      .expect(201);
    await ownerB.agent
      .post('/api/v1/services')
      .send({ name: 'Color', durationMinutes: 90, priceMinor: 20_000, currency: 'AMD' })
      .expect(201);
    await insertBooking(tenantB, { afterHours: true, valueMinor: 15_000, dayOffset: 1 });
    await insertBooking(tenantB, { afterHours: false, valueMinor: 5_000, dayOffset: 2 });
    await withTenantContext(tenantB, (tx) =>
      tx.channelConnection.create({
        data: {
          tenantId: tenantB,
          type: 'INSTAGRAM',
          status: 'CONNECTED',
          externalAccountId: `ig-${randomUUID()}`,
        },
      }),
    );
    const conv = await ownerB.agent.post('/api/v1/sandbox/conversations').expect(201);
    const convId = (conv.body as { id: string }).id;
    await ownerB.agent
      .post(`/api/v1/sandbox/conversations/${convId}/messages`)
      .send({ body: 'Hello!' })
      .expect(200);

    const b = await summary(ownerB);
    expect(b.servicesCount).toBe(2);
    expect(b.averageServicePriceMinor).toBe(15_000);
    expect(b.bookings).toEqual({
      totalThisMonth: 2,
      afterHoursThisMonth: 1,
      estimatedRevenueMinor: 20_000,
    });
    expect(b.channels.instagramConnected).toBe(true);
    expect(b.channels.whatsappConnected).toBe(false);
    expect(b.sandboxSessionsCount).toBe(1);
    expect(b.sandboxMessagesCount).toBeGreaterThanOrEqual(2);
    expect(b.usage.messagesUsedThisMonth).toBe(0); // sandbox replies are not billable
    expect(b.onboarding).toMatchObject({ hasServices: true, hasTestedSandbox: true });

    const a = await summary(ownerA);
    expect(a.servicesCount).toBe(0);
    expect(a.bookings.totalThisMonth).toBe(0);
    expect(a.channels.instagramConnected).toBe(false);
    expect(a.sandboxSessionsCount).toBe(0);
  });
});

describe('GET /api/v1/templates', () => {
  it('returns all 6 verticals (localized)', async () => {
    const en = IndustryTemplateListResponseSchema.parse(
      (await agentA.agent.get('/api/v1/templates').expect(200)).body,
    );
    expect(en.items.map((i) => i.slug)).toEqual([...INDUSTRY_TEMPLATE_SLUGS]);
    const hy = IndustryTemplateListResponseSchema.parse(
      (await agentA.agent.get('/api/v1/templates?locale=hy').expect(200)).body,
    );
    expect(hy.items.find((i) => i.slug === 'dental-clinic')?.name).toBe(DENTAL.name.hy);
    // AMD workspace: sample prices are the unchanged AMD reference prices.
    const dental = en.items.find((i) => i.slug === 'dental-clinic');
    expect(dental?.sampleServices.map((s) => [s.priceMinor, s.currency])).toEqual(
      DENTAL.services.map((s) => [s.priceAmd, 'AMD']),
    );
  });

  it('previews sample prices in the workspace currency (USD)', async () => {
    const list = IndustryTemplateListResponseSchema.parse(
      (await ownerUsd.agent.get('/api/v1/templates').expect(200)).body,
    );
    const beauty = list.items.find((i) => i.slug === 'beauty-salon');
    expect(beauty?.sampleServices.map((s) => [s.priceMinor, s.currency])).toEqual(
      INDUSTRY_TEMPLATES['beauty-salon'].services.map((s) => [
        starterPriceMinor(s.priceAmd, 'USD'),
        'USD',
      ]),
    );
  });
});

describe('POST /api/v1/templates/:slug/apply', () => {
  it('rejects AGENT with 403 FORBIDDEN', async () => {
    const res = await agentA.agent
      .post('/api/v1/templates/dental-clinic/apply')
      .send({ mode: 'merge' });
    expect(res.status).toBe(403);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('FORBIDDEN');
  });

  it('returns 404 for an unknown slug and 400 for an invalid body', async () => {
    const res = await apply(ownerA, 'pet-grooming', 'merge');
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('NOT_FOUND');
    const bad = await ownerA.agent
      .post('/api/v1/templates/dental-clinic/apply')
      .send({ mode: 'overwrite' });
    expect(bad.status).toBe(400);
  });

  it('OWNER applies dental-clinic: services, READY FAQ chunks with embeddings, AI config, audit', async () => {
    const tenantA = ownerA.me.tenant.id;
    const res = await apply(ownerA, 'dental-clinic', 'merge');
    expect(res.status).toBe(200);
    const body = ApplyTemplateResponseSchema.parse(res.body);
    expect(body).toMatchObject({
      appliedSlug: 'dental-clinic',
      servicesCount: DENTAL.services.length,
      servicesCreated: DENTAL.services.length,
      chunksCreated: DENTAL.faq.length,
    });

    expect((await activeServiceNames(tenantA)).sort()).toEqual(
      DENTAL.services.map((s) => s.name.en).sort(),
    );

    const { source, embedded, audit, aiConfig } = await withTenantContext(tenantA, async (tx) => ({
      source: await tx.knowledgeSource.findUniqueOrThrow({ where: { id: body.knowledgeSourceId } }),
      embedded: await tx.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM knowledge_chunks
        WHERE source_id = ${body.knowledgeSourceId}::uuid AND embedding IS NOT NULL`,
      audit: await tx.auditLog.findFirst({
        where: { tenantId: tenantA, action: 'template.applied' },
        orderBy: { createdAt: 'desc' },
      }),
      aiConfig: await tx.aiConfig.findUniqueOrThrow({ where: { tenantId: tenantA } }),
    }));
    expect(source).toMatchObject({
      type: 'FAQ',
      status: 'READY',
      storageKey: null,
      title: templateFaqTitle(DENTAL),
    });
    expect(source.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Number(embedded[0]?.n)).toBe(DENTAL.faq.length);
    expect(audit?.metadata).toMatchObject({
      slug: 'dental-clinic',
      mode: 'merge',
      servicesCreated: DENTAL.services.length,
      chunksCreated: DENTAL.faq.length,
    });
    expect(audit?.correlationId).toBeTruthy();
    expect(aiConfig.personaName).toBe(DENTAL.aiConfig.personaName);
    expect(aiConfig.systemPromptOverride).toMatch(/never diagnose/i);
    // All 9 advertised languages, primary HY / RU / EN first.
    expect(aiConfig.supportedLanguages).toEqual([...DEFAULT_AI_LANGUAGES]);
    expect([...aiConfig.supportedLanguages].sort()).toEqual([...SUPPORTED_AI_LANGUAGES].sort());

    const s = await summary(ownerA);
    expect(s.onboarding).toMatchObject({
      hasAiConfig: true,
      hasServices: true,
      hasKnowledge: true,
    });
  });

  it('makes the dental FAQ immediately searchable via /knowledge/search', async () => {
    const res = await ownerA.agent
      .post('/api/v1/knowledge/search')
      .send({ query: 'How often should I get a professional teeth cleaning?', topN: 3 });
    expect(res.status).toBe(200);
    const hits = KnowledgeSearchResponseSchema.parse(res.body).items;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.sourceTitle).toBe(templateFaqTitle(DENTAL));
    expect(hits[0]?.content).toContain('6 months');
  });

  it('is idempotent in merge mode (no duplicate services, chunks replaced)', async () => {
    const tenantA = ownerA.me.tenant.id;
    const again = ApplyTemplateResponseSchema.parse(
      (await apply(ownerA, 'dental-clinic', 'merge').expect(200)).body,
    );
    expect(again.servicesCreated).toBe(0);
    expect(again.servicesCount).toBe(DENTAL.services.length);
    const counts = await withTenantContext(tenantA, async (tx) => ({
      sources: await tx.knowledgeSource.count({ where: { title: templateFaqTitle(DENTAL) } }),
      chunks: await tx.knowledgeChunk.count({ where: { sourceId: again.knowledgeSourceId } }),
    }));
    expect(counts).toEqual({ sources: 1, chunks: DENTAL.faq.length });
  });

  it('serializes concurrent merge applies (advisory lock) without duplicates', async () => {
    const tenantC = ownerC.me.tenant.id;
    const results = await Promise.all([
      apply(ownerC, 'beauty-salon', 'merge'),
      apply(ownerC, 'beauty-salon', 'merge'),
      apply(ownerC, 'beauty-salon', 'merge'),
    ]);
    for (const r of results) expect(r.status).toBe(200);
    const names = await activeServiceNames(tenantC);
    expect(names).toHaveLength(INDUSTRY_TEMPLATES['beauty-salon'].services.length);
    expect(new Set(names).size).toBe(names.length);
    const sources = await withTenantContext(tenantC, (tx) =>
      tx.knowledgeSource.count({
        where: { title: templateFaqTitle(INDUSTRY_TEMPLATES['beauty-salon']) },
      }),
    );
    expect(sources).toBe(1);
  });

  it('replace mode soft-deactivates booked services, deletes the rest, swaps template FAQ', async () => {
    const tenantA = ownerA.me.tenant.id;
    const booked = await withTenantContext(tenantA, (tx) =>
      tx.service.findFirstOrThrow({ where: { tenantId: tenantA, isActive: true } }),
    );
    await insertBooking(tenantA, {
      serviceId: booked.id,
      afterHours: false,
      valueMinor: 5_000,
      dayOffset: 5,
    });

    const res = ApplyTemplateResponseSchema.parse(
      (await apply(ownerA, 'restaurant', 'replace', 'hy').expect(200)).body,
    );
    const restaurant = INDUSTRY_TEMPLATES.restaurant;
    expect(res.servicesCreated).toBe(restaurant.services.length);
    expect(res.servicesDeactivated).toBe(DENTAL.services.length);

    const state = await withTenantContext(tenantA, async (tx) => ({
      bookedRow: await tx.service.findUnique({ where: { id: booked.id } }),
      total: await tx.service.count({ where: { tenantId: tenantA } }),
      dentalFaq: await tx.knowledgeSource.count({ where: { title: templateFaqTitle(DENTAL) } }),
      restaurantFaq: await tx.knowledgeSource.count({
        where: { title: templateFaqTitle(restaurant), status: 'READY' },
      }),
    }));
    expect(state.bookedRow?.isActive).toBe(false);
    // booked (inactive) dental service + restaurant services; other dental rows deleted
    expect(state.total).toBe(restaurant.services.length + 1);
    expect(state.dentalFaq).toBe(0);
    expect(state.restaurantFaq).toBe(1);
    expect((await activeServiceNames(tenantA)).sort()).toEqual(
      restaurant.services.map((s) => s.name.hy).sort(),
    );

    // Re-applying after a soft-deactivation never hits a unique violation.
    await apply(ownerA, 'dental-clinic', 'merge').expect(200);
  });

  it('seeds services in the workspace currency with scaled minor units (USD tenant)', async () => {
    const tenantUsd = ownerUsd.me.tenant.id;
    const beauty = INDUSTRY_TEMPLATES['beauty-salon'];
    const res = await apply(ownerUsd, 'beauty-salon', 'merge', 'en');
    expect(res.status).toBe(200);
    const services = await withTenantContext(tenantUsd, (tx) =>
      tx.service.findMany({
        where: { tenantId: tenantUsd, isActive: true },
        select: { name: true, priceMinor: true, currency: true },
      }),
    );
    expect(services).toHaveLength(beauty.services.length);
    const expected = new Map(
      beauty.services.map((s) => [s.name.en, starterPriceMinor(s.priceAmd, 'USD')]),
    );
    for (const svc of services) {
      expect(svc.currency).toBe('USD');
      expect(Number.isSafeInteger(svc.priceMinor)).toBe(true);
      expect(svc.priceMinor % 100).toBe(0);
      expect(svc.priceMinor).toBe(expected.get(svc.name));
    }
    // Sanity: a USD price is not the raw AMD amount.
    const priced = beauty.services.find((s) => s.priceAmd > 0);
    expect(priced).toBeDefined();
    if (priced !== undefined) {
      expect(expected.get(priced.name.en)).not.toBe(priced.priceAmd);
    }
  });

  it('never touches another tenant', async () => {
    const before = await summary(ownerB);
    expect(before.servicesCount).toBe(2);
    expect(before.knowledgeSourcesReady).toBe(0);
    const tenantB = ownerB.me.tenant.id;
    const audits = await withTenantContext(tenantB, (tx) =>
      tx.auditLog.count({ where: { action: 'template.applied' } }),
    );
    expect(audits).toBe(0);
  });
});
