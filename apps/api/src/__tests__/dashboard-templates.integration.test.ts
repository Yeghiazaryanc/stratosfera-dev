import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  AiConfigResponseSchema,
  ApplyTemplateResponseSchema,
  DEFAULT_AI_LANGUAGES,
  DashboardSummaryResponseSchema,
  ErrorResponseSchema,
  INDUSTRY_KEYS,
  KbDocumentSchema,
  KnowledgeSearchResponseSchema,
  PLAN_TIERS,
  SUPPORTED_AI_LANGUAGES,
  TRIAL_PLAN_TIER,
  TemplateCatalogResponseSchema,
  containsPlaceholder,
  getSubTemplate,
  sanitizeKnowledgeDocument,
  starterServicePrice,
  templateKbTitle,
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
let ownerD: Owner;

const DENTAL = getSubTemplate('dental');
const BEAUTY = getSubTemplate('beauty_salon');
const RESTAURANT = getSubTemplate('restaurant');
const ARMENIAN = /\p{Script=Armenian}/u;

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

async function catalog(owner: { agent: Owner['agent'] }, query = '') {
  const res = await owner.agent.get(`/api/v1/templates/catalog${query}`);
  expect(res.status).toBe(200);
  return TemplateCatalogResponseSchema.parse(res.body);
}

/** All chunk texts of a source, in order. */
async function chunkTexts(tenantId: string, sourceId: string): Promise<string[]> {
  const rows = await withTenantContext(tenantId, (tx) =>
    tx.knowledgeChunk.findMany({
      where: { sourceId },
      orderBy: { chunkIndex: 'asc' },
      select: { content: true },
    }),
  );
  return rows.map((r) => r.content);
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
  ownerD = await fixtures.registerOwner(app, 'dash-d');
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

describe('GET /api/v1/templates/catalog', () => {
  it('lists 7 categories → 15 sub-templates, strictly in one language', async () => {
    const en = await catalog(agentA, '?locale=en');
    expect(en.locale).toBe('en');
    expect(en.categories).toHaveLength(7);
    const keys = en.categories.flatMap((c) => c.subTemplates.map((s) => s.key));
    expect([...keys].sort()).toEqual([...INDUSTRY_KEYS].sort());
    for (const c of en.categories) {
      expect(c.name).not.toMatch(ARMENIAN);
      for (const s of c.subTemplates) {
        expect(`${s.name} ${s.greeting} ${s.services.map((x) => x.name).join(' ')}`).not.toMatch(
          ARMENIAN,
        );
      }
    }
    const hy = await catalog(agentA, '?locale=hy');
    const dental = hy.categories.flatMap((c) => c.subTemplates).find((s) => s.key === 'dental');
    expect(dental?.name).toBe(DENTAL.locales.hy.name);
    for (const s of dental?.services ?? []) expect(s.name).toMatch(ARMENIAN);
  });

  it('defaults to the workspace language', async () => {
    const tenantId = agentA.me.tenant.id;
    const { defaultLanguage } = await withTenantContext(tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { defaultLanguage: true } }),
    );
    expect((await catalog(agentA)).locale).toBe(defaultLanguage === 'hy' ? 'hy' : 'en');
  });

  it('previews prices: fixed in AMD, FREE as 0, UNSET as null (never 0)', async () => {
    const en = await catalog(agentA, '?locale=en');
    const dental = en.categories.flatMap((c) => c.subTemplates).find((s) => s.key === 'dental');
    expect(dental?.services.map((s) => [s.priceStatus, s.priceMinor, s.currency])).toEqual(
      DENTAL.locales.en.services.map((s) => {
        const { priceMinor, priceStatus } = starterServicePrice(s.price, 'AMD');
        return [priceStatus, priceStatus === 'UNSET' ? null : priceMinor, 'AMD'];
      }),
    );
    expect(dental?.kbHiddenLines).toBeGreaterThan(0);
    expect(dental?.promoCount).toBeGreaterThan(0);
  });

  it('previews fixed prices in the workspace currency (USD)', async () => {
    const list = await catalog(ownerUsd, '?locale=en');
    const beauty = list.categories
      .flatMap((c) => c.subTemplates)
      .find((s) => s.key === 'beauty_salon');
    expect(beauty?.services.map((s) => [s.priceMinor, s.currency])).toEqual(
      BEAUTY.locales.en.services.map((s) => {
        const { priceMinor, priceStatus } = starterServicePrice(s.price, 'USD');
        return [priceStatus === 'UNSET' ? null : priceMinor, 'USD'];
      }),
    );
  });

  it('the removed v1 list endpoint is gone', async () => {
    expect((await agentA.agent.get('/api/v1/templates')).status).toBe(404);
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

  it('OWNER applies dental in Armenian only: services, sanitized READY KB, AI config, audit', async () => {
    const tenantA = ownerA.me.tenant.id;
    const res = await apply(ownerA, 'dental', 'merge', 'hy');
    expect(res.status).toBe(200);
    const body = ApplyTemplateResponseSchema.parse(res.body);
    const hyServices = DENTAL.locales.hy.services;
    expect(body).toMatchObject({
      industryKey: 'dental',
      locale: 'hy',
      servicesCount: hyServices.length,
      servicesCreated: hyServices.length,
      knowledgePreserved: false,
    });
    expect(body.chunksCreated).toBeGreaterThan(0);
    expect(body.hiddenLines).toBe(sanitizeKnowledgeDocument(DENTAL.locales.hy.kb).hiddenCount);

    expect((await activeServiceNames(tenantA)).sort()).toEqual(
      hyServices.map((s) => s.name).sort(),
    );
    const priced = await withTenantContext(tenantA, (tx) =>
      tx.service.findMany({
        where: { tenantId: tenantA, isActive: true },
        select: { name: true, priceMinor: true, priceStatus: true },
      }),
    );
    for (const s of hyServices) {
      const row = priced.find((p) => p.name === s.name);
      expect(row).toMatchObject(starterServicePrice(s.price, 'AMD'));
    }

    // Zero placeholder leakage, no disabled promo, no English copy in the chunks.
    const chunks = await chunkTexts(tenantA, body.knowledgeSourceId);
    expect(chunks.join('\n\n')).toBe(sanitizeKnowledgeDocument(DENTAL.locales.hy.kb).text);
    for (const chunk of chunks) {
      expect(containsPlaceholder(chunk)).toBe(false);
      expect(chunk).toMatch(ARMENIAN);
    }
    for (const line of DENTAL.locales.hy.kb.sections.flatMap((s) => s.lines)) {
      if (line.kind === 'promo') expect(chunks.join('\n')).not.toContain(line.text);
    }
    for (const line of DENTAL.locales.en.kb.sections.flatMap((s) => s.lines)) {
      expect(chunks.join('\n')).not.toContain(line.text);
    }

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
      title: templateKbTitle(DENTAL, 'hy'),
      templateKey: 'dental',
      locale: 'hy',
      indexGeneration: 1,
      indexedGeneration: 1,
      editedAt: null,
    });
    expect(source.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Number(embedded[0]?.n)).toBe(body.chunksCreated);
    expect(audit?.metadata).toMatchObject({
      industryKey: 'dental',
      mode: 'merge',
      locale: 'hy',
      servicesCreated: hyServices.length,
      chunksCreated: body.chunksCreated,
    });
    expect(audit?.correlationId).toBeTruthy();
    expect(aiConfig).toMatchObject({
      personaName: DENTAL.locales.hy.personaName,
      fallbackMessage: DENTAL.locales.hy.fallbackMessage,
      appliedTemplateKey: 'dental',
      appliedTemplateLocale: 'hy',
    });
    expect(aiConfig.systemPromptOverride).toMatch(/never diagnose/i);
    expect(aiConfig.systemPromptOverride).toContain(DENTAL.locales.hy.greeting);
    // Prompt rules are not run through the KB sanitizer (guardrail keeps its examples).
    expect(aiConfig.systemPromptOverride).toContain('$[Price]');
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

  it('makes the template KB immediately searchable via /knowledge/search', async () => {
    const res = await ownerA.agent
      .post('/api/v1/knowledge/search')
      .send({ query: 'Ապահովագրություն պոլիսի ծածկույթ', topN: 3 });
    expect(res.status).toBe(200);
    const hits = KnowledgeSearchResponseSchema.parse(res.body).items;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.sourceTitle).toBe(templateKbTitle(DENTAL, 'hy'));
    for (const hit of hits) expect(containsPlaceholder(hit.content)).toBe(false);
  });

  it('is idempotent in merge mode (no duplicate services, chunks swapped, generation bumped)', async () => {
    const tenantA = ownerA.me.tenant.id;
    const again = ApplyTemplateResponseSchema.parse(
      (await apply(ownerA, 'dental', 'merge', 'hy').expect(200)).body,
    );
    expect(again.servicesCreated).toBe(0);
    expect(again.servicesCount).toBe(DENTAL.locales.hy.services.length);
    const state = await withTenantContext(tenantA, async (tx) => ({
      sources: await tx.knowledgeSource.count({ where: { templateKey: { not: null } } }),
      source: await tx.knowledgeSource.findUniqueOrThrow({
        where: { id: again.knowledgeSourceId },
        select: { indexGeneration: true, indexedGeneration: true },
      }),
      chunks: await tx.knowledgeChunk.count({ where: { sourceId: again.knowledgeSourceId } }),
    }));
    expect(state).toEqual({
      sources: 1,
      source: { indexGeneration: 2, indexedGeneration: 2 },
      chunks: again.chunksCreated,
    });
  });

  it('accepts legacy v1 slugs as aliases', async () => {
    const res = ApplyTemplateResponseSchema.parse(
      (await apply(ownerA, 'dental-clinic', 'merge', 'hy').expect(200)).body,
    );
    expect(res.industryKey).toBe('dental');
  });

  it('serializes concurrent merge applies (advisory lock) without duplicates', async () => {
    const tenantC = ownerC.me.tenant.id;
    const results = await Promise.all([
      apply(ownerC, 'beauty_salon', 'merge', 'en'),
      apply(ownerC, 'beauty_salon', 'merge', 'en'),
      apply(ownerC, 'beauty_salon', 'merge', 'en'),
    ]);
    for (const r of results) expect(r.status).toBe(200);
    const names = await activeServiceNames(tenantC);
    expect(names).toHaveLength(BEAUTY.locales.en.services.length);
    expect(new Set(names).size).toBe(names.length);
    const sources = await withTenantContext(tenantC, (tx) =>
      tx.knowledgeSource.count({ where: { templateKey: 'beauty_salon', locale: 'en' } }),
    );
    expect(sources).toBe(1);
  });

  it('switching language replaces the KB (never two languages) and removes legacy FAQs', async () => {
    const tenantD = ownerD.me.tenant.id;
    await withTenantContext(tenantD, (tx) =>
      tx.knowledgeSource.create({
        data: {
          tenantId: tenantD,
          title: 'Dental Clinic — Starter FAQ',
          type: 'FAQ',
          status: 'READY',
        },
      }),
    );
    await apply(ownerD, 'dental', 'merge', 'en').expect(200);
    const res = ApplyTemplateResponseSchema.parse(
      (await apply(ownerD, 'dental', 'merge', 'hy').expect(200)).body,
    );
    const sources = await withTenantContext(tenantD, (tx) =>
      tx.knowledgeSource.findMany({ select: { id: true, templateKey: true, locale: true } }),
    );
    expect(sources).toEqual([{ id: res.knowledgeSourceId, templateKey: 'dental', locale: 'hy' }]);
  });

  it('merge keeps an owner-edited KB document; replace overwrites it', async () => {
    const tenantD = ownerD.me.tenant.id;
    const source = await withTenantContext(tenantD, (tx) =>
      tx.knowledgeSource.findFirstOrThrow({ where: { templateKey: 'dental', locale: 'hy' } }),
    );
    const promo = DENTAL.locales.hy.kb.sections
      .flatMap((s) => s.lines)
      .find((l) => l.kind === 'promo');
    expect(promo).toBeDefined();
    if (promo === undefined) return;
    await ownerD.agent
      .patch(`/api/v1/knowledge/sources/${source.id}/lines/${promo.id}`)
      .send({ enabled: true })
      .expect(202);

    const merged = ApplyTemplateResponseSchema.parse(
      (await apply(ownerD, 'dental', 'merge', 'hy').expect(200)).body,
    );
    expect(merged).toMatchObject({ knowledgePreserved: true, chunksCreated: 0 });
    const kept = await withTenantContext(tenantD, (tx) =>
      tx.knowledgeSource.findUniqueOrThrow({ where: { id: source.id } }),
    );
    expect(kept.editedAt).not.toBeNull();
    const promoEnabled = (doc: unknown) =>
      KbDocumentSchema.parse(doc)
        .sections.flatMap((s) => s.lines)
        .find((l) => l.id === promo.id)?.enabled;
    expect(promoEnabled(kept.document)).toBe(true);

    const replaced = ApplyTemplateResponseSchema.parse(
      (await apply(ownerD, 'dental', 'replace', 'hy').expect(200)).body,
    );
    expect(replaced.knowledgePreserved).toBe(false);
    const fresh = await withTenantContext(tenantD, (tx) =>
      tx.knowledgeSource.findUniqueOrThrow({ where: { id: replaced.knowledgeSourceId } }),
    );
    expect(fresh.editedAt).toBeNull();
    expect(promoEnabled(fresh.document)).toBe(false);
    for (const chunk of await chunkTexts(tenantD, fresh.id)) {
      expect(chunk).not.toContain(promo.text);
    }
  });

  it('replace mode soft-deactivates booked services, deletes the rest, swaps the template KB', async () => {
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
    const restaurantServices = RESTAURANT.locales.hy.services;
    expect(res.servicesCreated).toBe(restaurantServices.length);
    expect(res.servicesDeactivated).toBe(DENTAL.locales.hy.services.length);

    const state = await withTenantContext(tenantA, async (tx) => ({
      bookedRow: await tx.service.findUnique({ where: { id: booked.id } }),
      total: await tx.service.count({ where: { tenantId: tenantA } }),
      dentalKb: await tx.knowledgeSource.count({ where: { templateKey: 'dental' } }),
      restaurantKb: await tx.knowledgeSource.count({
        where: { templateKey: 'restaurant', locale: 'hy', status: 'READY' },
      }),
    }));
    expect(state.bookedRow?.isActive).toBe(false);
    // booked (inactive) dental service + restaurant services; other dental rows deleted
    expect(state.total).toBe(restaurantServices.length + 1);
    expect(state.dentalKb).toBe(0);
    expect(state.restaurantKb).toBe(1);
    expect((await activeServiceNames(tenantA)).sort()).toEqual(
      restaurantServices.map((s) => s.name).sort(),
    );

    // Re-applying after a soft-deactivation never hits a unique violation.
    await apply(ownerA, 'dental', 'merge', 'hy').expect(200);
  });

  it('seeds services in the workspace currency with scaled minor units (USD tenant)', async () => {
    const tenantUsd = ownerUsd.me.tenant.id;
    const res = await apply(ownerUsd, 'beauty_salon', 'merge', 'en');
    expect(res.status).toBe(200);
    const services = await withTenantContext(tenantUsd, (tx) =>
      tx.service.findMany({
        where: { tenantId: tenantUsd, isActive: true },
        select: { name: true, priceMinor: true, priceStatus: true, currency: true },
      }),
    );
    expect(services).toHaveLength(BEAUTY.locales.en.services.length);
    for (const svc of services) {
      const spec = BEAUTY.locales.en.services.find((s) => s.name === svc.name);
      expect(spec).toBeDefined();
      if (spec === undefined) continue;
      expect(svc.currency).toBe('USD');
      expect(svc.priceMinor % 100).toBe(0);
      expect(svc).toMatchObject(starterServicePrice(spec.price, 'USD'));
      if (spec.price.kind === 'fixed') expect(svc.priceMinor).not.toBe(spec.price.amountAmd);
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
