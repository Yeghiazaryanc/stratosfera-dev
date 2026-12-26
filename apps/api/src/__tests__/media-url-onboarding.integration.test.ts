import { randomUUID } from 'node:crypto';
import { prisma, withTenantContext } from '@stratosfera/db';
import {
  ErrorResponseSchema,
  IndexingJobPayloadSchema,
  KnowledgeSearchResponseSchema,
  KnowledgeSourceDetailSchema,
  KnowledgeSourceSchema,
  MessagePageSchema,
  OnboardingStatusSchema,
  PresignUploadResponseSchema,
  SandboxConversationSchema,
  SendSandboxMessageResponseSchema,
  ServiceImportResultSchema,
  ServicePageSchema,
} from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../lib/logger';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import type { AnalyzeImageInput } from '../modules/ai/media-provider';
import { MOCK_TRANSCRIPTS, MockMediaProvider } from '../modules/ai/mock-media-provider';
import type {
  EngagementDispatcher,
  EngagementMessage,
} from '../modules/engagement/engagement-dispatcher';
import { processFollowUpJob, processReviewJob } from '../modules/engagement/engagement-worker';
import { processIndexingJob } from '../modules/knowledge/indexing-worker';
import {
  TestFixtures,
  buildTestApp,
  createFakeWebFetcher,
  createRecordingEngagementScheduler,
  createRecordingQueue,
  createTestStorage,
  testFileParser,
} from './helpers/test-app';
import { buildXlsx, sheetXml, xlsxEntries } from './helpers/xlsx-fixture';
import { buildZip } from './helpers/zip-fixture';

const logger = createLogger({ level: 'silent' });
const storage = createTestStorage();
const indexingQueue = createRecordingQueue();
const engagement = createRecordingEngagementScheduler();

const PRICE_PAGE = `<!doctype html><html><head><title>Aura Beauty — Prices</title>
<meta name="description" content="Beauty salon price list"><script>window.secret = 1</script></head>
<body><nav>Home · Prices · Contacts</nav><main><h1>Price list</h1>
<p>Balayage hair coloring — 25 000 AMD, takes 3 hours.</p>
<p>Keratin straightening treatment — 30 000 AMD.</p>
<p>Students get a 10% discount on weekdays.</p></main><footer>© Aura</footer></body></html>`;

const app = buildTestApp({
  objectStorage: storage,
  indexingQueue,
  engagementScheduler: engagement,
  urlFetcher: createFakeWebFetcher(
    {
      'https://aura-beauty.example/prices': { body: PRICE_PAGE },
      'https://aura-beauty.example/nested': { body: '<div>'.repeat(300_000) },
      'https://aura-beauty.example/redirect': {
        status: 302,
        location: 'http://169.254.169.254/latest/meta-data/',
      },
    },
    { 'rebind.example': '10.0.0.7' },
  ),
});
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Member = Awaited<ReturnType<TestFixtures['addMemberAndLogin']>>;
let ownerA: Owner;
let ownerB: Owner;
let agentA: Member;

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-body-for-tests'),
]);
const WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]),
  Buffer.alloc(2048, 7),
]);

/** Binary supertest body (`.buffer(true)`) as a Buffer. */
function bytesOf(res: { body: unknown }): Buffer {
  return Buffer.isBuffer(res.body) ? res.body : Buffer.alloc(0);
}

/** Runs every queued indexing job in-process (same code path as the worker). */
async function drainIndexing(): Promise<void> {
  const embeddingProvider = new MockEmbeddingProvider();
  while (indexingQueue.payloads.length > 0) {
    const payload = IndexingJobPayloadSchema.parse(indexingQueue.payloads.shift());
    await processIndexingJob(
      { storage, fileParser: testFileParser, embeddingProvider, logger },
      payload,
    );
  }
}

async function newConversation(agent: Owner['agent']): Promise<string> {
  const res = await agent.post('/api/v1/sandbox/conversations').expect(201);
  return SandboxConversationSchema.parse(res.body).id;
}

beforeAll(async () => {
  ownerA = await fixtures.registerOwner(app, 'media-a');
  ownerB = await fixtures.registerOwner(app, 'media-b');
  agentA = await fixtures.addMemberAndLogin(app, ownerA.me.tenant.id, 'AGENT', 'media-agent');
  await ownerA.agent
    .post('/api/v1/services')
    .send({ name: 'Hair coloring', durationMinutes: 120, priceMinor: 25_000, currency: 'AMD' })
    .expect(201);
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('POST /api/v1/knowledge/url (SSRF-safe 1-click import)', () => {
  it.each([
    'http://127.0.0.1/',
    'http://localhost:8080/admin',
    'file:///etc/passwd',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://rebind.example/',
    'https://aura-beauty.example/redirect',
  ])('rejects %s with VALIDATION_ERROR and creates nothing', async (url) => {
    const res = await ownerA.agent.post('/api/v1/knowledge/url').send({ url });
    expect([400, 422]).toContain(res.status);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/10\.0\.0\.7|169\.254/u);
  });

  it('enforces RBAC: AGENT → 403', async () => {
    const res = await agentA.agent
      .post('/api/v1/knowledge/url')
      .send({ url: 'https://aura-beauty.example/prices' });
    expect(res.status).toBe(403);
  });

  it('refuses a page that chokes the parser while the API keeps answering', async () => {
    const pending = ownerA.agent
      .post('/api/v1/knowledge/url')
      .send({ url: 'https://aura-beauty.example/nested' })
      .then((res) => res);
    const started = performance.now();
    await ownerB.agent.get('/health/live').expect(200);
    await ownerB.agent.get('/api/v1/services').expect(200);
    expect(performance.now() - started).toBeLessThan(1_000);
    const res = await pending;
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.fieldErrors?.url?.[0]).toContain(
      'too large or complex',
    );
    expect(indexingQueue.payloads).toHaveLength(0);
  }, 15_000);

  it('imports a safe page into READY chunks searchable via /knowledge/search', async () => {
    const res = await ownerA.agent
      .post('/api/v1/knowledge/url')
      .set('x-correlation-id', 'url-import-test')
      .send({ url: 'https://aura-beauty.example/prices' });
    expect(res.status).toBe(202);
    const source = KnowledgeSourceSchema.parse(res.body);
    expect(source).toMatchObject({
      type: 'URL',
      status: 'PENDING',
      title: 'Aura Beauty — Prices',
      sourceUrl: 'https://aura-beauty.example/prices',
      hasFile: true,
    });

    await drainIndexing();
    const detail = KnowledgeSourceDetailSchema.parse(
      (await ownerA.agent.get(`/api/v1/knowledge/sources/${source.id}`).expect(200)).body,
    );
    expect(detail.status).toBe('READY');
    const allText = detail.chunks.map((c) => c.content).join('\n');
    expect(allText).toContain('Balayage hair coloring — 25 000 AMD');
    expect(allText).not.toMatch(/window\.secret|Home · Prices|© Aura/u);

    const search = KnowledgeSearchResponseSchema.parse(
      (
        await ownerA.agent
          .post('/api/v1/knowledge/search')
          .send({ query: 'balayage hair coloring price' })
          .expect(200)
      ).body,
    );
    expect(search.items[0]?.sourceId).toBe(source.id);

    const audit = await withTenantContext(ownerA.me.tenant.id, (tx) =>
      tx.auditLog.findFirst({ where: { action: 'knowledge.url_imported', resourceId: source.id } }),
    );
    expect(audit?.metadata).toMatchObject({ host: 'aura-beauty.example' });
    // Tenant B cannot see it.
    await ownerB.agent.get(`/api/v1/knowledge/sources/${source.id}`).expect(404);
  });

  it('indexes an uploaded .csv price list (presign → PUT → confirm)', async () => {
    const csv =
      'service,price,discount\nGel manicure,10000,\nBalayage,25000,"=HYPERLINK(""http://evil"")"\n';
    const presign = await ownerA.agent
      .post('/api/v1/knowledge/sources/presign')
      .send({
        title: 'Price list CSV',
        fileName: 'prices.csv',
        contentType: 'text/csv',
        sizeBytes: Buffer.byteLength(csv),
      })
      .expect(201);
    const { source, upload } = PresignUploadResponseSchema.parse(presign.body);
    await ownerA.agent.put(upload.url).set('content-type', 'text/csv').send(csv).expect(200);
    await ownerA.agent.post(`/api/v1/knowledge/sources/${source.id}/confirm-upload`).expect(202);
    await drainIndexing();
    const detail = KnowledgeSourceDetailSchema.parse(
      (await ownerA.agent.get(`/api/v1/knowledge/sources/${source.id}`).expect(200)).body,
    );
    expect(detail).toMatchObject({ status: 'READY', type: 'SPREADSHEET' });
    const text = detail.chunks.map((c) => c.content).join('\n');
    expect(text).toContain('service: Gel manicure');
    expect(text).toContain(`discount: '=HYPERLINK("http://evil")`);
  });

  it('rejects a spreadsheet presign over 2 MB', async () => {
    const res = await ownerA.agent.post('/api/v1/knowledge/sources/presign').send({
      title: 'Huge',
      fileName: 'huge.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 3 * 1024 * 1024,
    });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/v1/services/import', () => {
  it('imports a CSV catalog (merge), updating existing services by name', async () => {
    const csv =
      'Service,Price,Duration,Description\nhair coloring,27000,120,Updated price\nKeratin treatment,30000,150,\n';
    const res = await ownerA.agent
      .post('/api/v1/services/import')
      .field('mode', 'merge')
      .attach('file', Buffer.from(csv), { filename: 'services.csv', contentType: 'text/csv' });
    expect(res.status).toBe(200);
    expect(ServiceImportResultSchema.parse(res.body)).toEqual({
      mode: 'merge',
      totalRows: 2,
      created: 1,
      updated: 1,
      deactivated: 0,
    });
    const page = ServicePageSchema.parse(
      (await ownerA.agent.get('/api/v1/services?activeOnly=true').expect(200)).body,
    );
    expect(page.items.map((s) => [s.name, s.priceMinor])).toEqual([
      ['Hair coloring', 27_000],
      ['Keratin treatment', 30_000],
    ]);
    // Tenant isolation: tenant B's catalog is untouched.
    const other = ServicePageSchema.parse(
      (await ownerB.agent.get('/api/v1/services').expect(200)).body,
    );
    expect(other.items).toHaveLength(0);
  });

  it('imports an .xlsx in replace mode (soft-deactivates the rest) for tenant B only', async () => {
    await ownerB.agent
      .post('/api/v1/services')
      .send({ name: 'Old service', durationMinutes: 30, priceMinor: 1_000, currency: 'AMD' })
      .expect(201);
    const xlsx = buildXlsx([
      ['Name', 'Price', 'Duration minutes'],
      ['Facial', 18000, 60],
    ]);
    const res = await ownerB.agent
      .post('/api/v1/services/import?mode=replace')
      .attach('file', xlsx, {
        filename: 'catalog.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    expect(res.status).toBe(200);
    expect(ServiceImportResultSchema.parse(res.body)).toMatchObject({ created: 1, deactivated: 1 });
    const activeA = ServicePageSchema.parse(
      (await ownerA.agent.get('/api/v1/services?activeOnly=true').expect(200)).body,
    );
    expect(activeA.items).toHaveLength(2);
  });

  it('returns row-level errors and writes nothing on invalid rows', async () => {
    const res = await ownerA.agent
      .post('/api/v1/services/import')
      .attach('file', Buffer.from('name,price\nGood,100\nBad,abc\n'), {
        filename: 's.csv',
        contentType: 'text/csv',
      });
    expect(res.status).toBe(400);
    const { error } = ErrorResponseSchema.parse(res.body);
    expect(error.fieldErrors).toHaveProperty(['rows.2.price']);
    const page = ServicePageSchema.parse(
      (await ownerA.agent.get('/api/v1/services').expect(200)).body,
    );
    expect(page.items.some((s) => s.name === 'Good')).toBe(false);
  });

  it('refuses a workbook with a far-away row, with a clear message', async () => {
    const res = await ownerA.agent
      .post('/api/v1/services/import')
      .attach('file', buildZip(xlsxEntries(sheetXml('<row r="900000000"/>'))), {
        filename: 'bomb.xlsx',
      });
    expect(res.status).toBe(400);
    const { error } = ErrorResponseSchema.parse(res.body);
    expect(error.fieldErrors?.file?.[0]).toContain('too large or complex');
  });

  it('enforces RBAC, a file, the 2 MB limit and rejects non-spreadsheets', async () => {
    await agentA.agent
      .post('/api/v1/services/import')
      .attach('file', Buffer.from('name,price\nA,1\n'), { filename: 'a.csv' })
      .expect(403);
    await ownerA.agent.post('/api/v1/services/import').field('mode', 'merge').expect(400);
    const big = await ownerA.agent
      .post('/api/v1/services/import')
      .attach('file', Buffer.alloc(2 * 1024 * 1024 + 10, 0x61), { filename: 'big.csv' });
    expect(big.status).toBe(413);
    expect(ErrorResponseSchema.parse(big.body).error.code).toBe('PAYLOAD_TOO_LARGE');
    const png = await ownerA.agent
      .post('/api/v1/services/import')
      .attach('file', PNG, { filename: 'x.csv', contentType: 'text/csv' });
    expect(png.status).toBe(400);
    const wrongField = await ownerA.agent
      .post('/api/v1/services/import')
      .attach('upload', Buffer.from('name,price\nA,1\n'), { filename: 'a.csv' });
    expect(wrongField.status).toBe(400);
  });
});

describe('Sandbox multimodal (MockMediaProvider)', () => {
  it('falls back politely when image & voice understanding is off', async () => {
    const conversationId = await newConversation(ownerB.agent);
    const res = await ownerB.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/media`)
      .attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry.mediaFallback).toBe(true);
    expect(body.telemetry.media?.visionSummary).toBeUndefined();
  });

  it('image → Vision analysis → catalog-aware reply', async () => {
    await ownerA.agent.patch('/api/v1/ai-config').send({ visionEnabled: true }).expect(200);
    const conversationId = await newConversation(ownerA.agent);
    const res = await ownerA.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/media`)
      .field('text', 'How much would this cost?')
      .attach('file', PNG, { filename: 'reference.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.userMessage).toMatchObject({ contentType: 'IMAGE' });
    expect(body.userMessage.media).toMatchObject({ kind: 'IMAGE', mimeType: 'image/png' });
    expect(body.userMessage.media?.transcript).toBe(body.telemetry.media?.visionSummary);
    expect(body.telemetry.media).toMatchObject({ inputType: 'IMAGE', providerMode: 'mock' });
    expect(body.telemetry.media?.visionSummary?.length).toBeGreaterThan(20);
    expect(body.telemetry.mediaFallback).toBe(false);
    expect(body.assistantMessage.body.length).toBeGreaterThan(0);
    expect(body.assistantMessage.isVoiceReply).toBe(false);
    // "How much" without a booking → Smart Follow-Up scheduled for this conversation.
    expect(engagement.followUps.map((f) => f.conversationId)).toContain(conversationId);

    // The uploaded image is served back to its tenant only.
    const url = body.userMessage.media?.url ?? '';
    const own = await ownerA.agent.get(url).buffer(true);
    expect(own.status).toBe(200);
    expect(own.headers['content-type']).toBe('image/png');
    expect(own.headers['x-content-type-options']).toBe('nosniff');
    expect(bytesOf(own).equals(PNG)).toBe(true);
  });

  it('answers 503, not a provider error, when too many files are waiting', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    class SlowMediaProvider extends MockMediaProvider {
      override async analyzeImage(input: AnalyzeImageInput, signal: AbortSignal) {
        await gate;
        return super.analyzeImage(input, signal);
      }
    }
    const busyApp = buildTestApp({ mediaProvider: new SlowMediaProvider() });
    // Two uploads per workspace: more from one of them would be its own 429.
    const chats: { owner: Owner; id: string }[] = [];
    for (const label of ['media-busy-a', 'media-busy-b', 'media-busy-c']) {
      const owner = await fixtures.registerOwner(busyApp, label);
      await owner.agent.patch('/api/v1/ai-config').send({ visionEnabled: true }).expect(200);
      for (let i = 0; i < 2; i += 1) {
        chats.push({ owner, id: await newConversation(owner.agent) });
      }
    }
    const upload = async ({ owner, id }: (typeof chats)[number]) => {
      const res = await owner.agent
        .post(`/api/v1/sandbox/conversations/${id}/media`)
        .attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });
      if (res.status === 503) release(); // the refused one lets the others go on
      return { id, res, tenantId: owner.me.tenant.id };
    };
    // One runs, four wait, the sixth is refused.
    const all = await Promise.all(chats.map(upload));
    expect(all.map((u) => u.res.status).sort()).toEqual([200, 200, 200, 200, 200, 503]);
    const refused = all.find((u) => u.res.status === 503);
    expect(ErrorResponseSchema.parse(refused?.res.body).error.code).toBe('SERVICE_UNAVAILABLE');
    const messages = await withTenantContext(refused?.tenantId ?? '', (tx) =>
      tx.message.findMany({ where: { conversationId: refused?.id ?? '' } }),
    );
    expect(messages.map((m) => m.senderType)).toEqual(['CUSTOMER']); // no "AI failed" note
  });

  it('one workspace holds at most two media places; another one still gets an answer', async () => {
    const waiting: (() => void)[] = [];
    let hold = true;
    class HeldMediaProvider extends MockMediaProvider {
      override async analyzeImage(input: AnalyzeImageInput, signal: AbortSignal) {
        if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
        return super.analyzeImage(input, signal);
      }
    }
    const heldApp = buildTestApp({ mediaProvider: new HeldMediaProvider() });
    const a = await fixtures.registerOwner(heldApp, 'media-cap-a');
    const b = await fixtures.registerOwner(heldApp, 'media-cap-b');
    for (const { agent } of [a, b]) {
      await agent.patch('/api/v1/ai-config').send({ visionEnabled: true }).expect(200);
    }
    const chatOf = new Map([
      [a, await newConversation(a.agent)],
      [b, await newConversation(b.agent)],
    ]);
    const send = async (owner: Owner) =>
      owner.agent
        .post(`/api/v1/sandbox/conversations/${chatOf.get(owner) ?? ''}/media`)
        .attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });
    const statuses: number[] = [];
    const three = [a, a, a].map(async (owner) => {
      const res = await send(owner);
      statuses.push(res.status);
      if (res.status === 429) expect(res.headers['retry-after']).toBe('5');
    });
    await vi.waitFor(() => {
      expect(statuses).toEqual([429]);
      expect(waiting).toHaveLength(1);
    });
    const fromB = send(b);
    hold = false;
    for (const go of waiting) go();
    expect((await fromB).status).toBe(200);
    await Promise.all(three);
    expect(statuses.sort()).toEqual([200, 200, 429]);
    expect((await send(a)).status).toBe(200);
  });

  it('voice note → STT → AI reply → TTS voice reply (isVoiceReply) with strict IDOR on media', async () => {
    await ownerA.agent
      .patch('/api/v1/ai-config')
      .send({ visionEnabled: true, voiceReplyEnabled: true, voiceId: 'nova' })
      .expect(200);
    const conversationId = await newConversation(ownerA.agent);
    const res = await ownerA.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/media`)
      // Chrome's MediaRecorder MIME carries codec parameters: must be accepted.
      .attach('file', WEBM, {
        filename: 'en-question.webm',
        contentType: 'audio/webm;codecs=opus',
      });
    expect(res.status).toBe(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.userMessage).toMatchObject({ contentType: 'AUDIO' });
    expect(body.userMessage.media?.transcript).toBe(MOCK_TRANSCRIPTS.en);
    expect(body.telemetry.media).toMatchObject({
      inputType: 'AUDIO',
      transcript: MOCK_TRANSCRIPTS.en,
      voiceReplyGenerated: true,
      providerMode: 'mock',
    });
    expect(body.assistantMessage.isVoiceReply).toBe(true);
    expect(body.assistantMessage.media).toMatchObject({ kind: 'AUDIO', mimeType: 'audio/wav' });

    const assistantId = body.assistantMessage.id;
    const audio = await ownerA.agent.get(`/api/v1/sandbox/media/${assistantId}`).buffer(true);
    expect(audio.status).toBe(200);
    expect(audio.headers['content-type']).toBe('audio/wav');
    expect(audio.headers['cache-control']).toBe('private, max-age=3600');
    expect(bytesOf(audio).toString('ascii', 0, 4)).toBe('RIFF');

    // Tenant B: 404 (never 403 — existence is not revealed), unauthenticated: 401.
    await ownerB.agent.get(`/api/v1/sandbox/media/${assistantId}`).expect(404);
    await ownerB.agent.get(`/api/v1/sandbox/media/${body.userMessage.id}`).expect(404);

    const row = await withTenantContext(ownerA.me.tenant.id, (tx) =>
      tx.message.findUniqueOrThrow({ where: { id: assistantId } }),
    );
    expect(row).toMatchObject({ isVoiceReply: true, contentType: 'TEXT' });

    const history = MessagePageSchema.parse(
      (
        await ownerA.agent
          .get(`/api/v1/sandbox/conversations/${conversationId}/messages`)
          .expect(200)
      ).body,
    );
    expect(history.items.find((m) => m.id === assistantId)?.isVoiceReply).toBe(true);
  });

  it('rejects spoofed / oversized / missing uploads with the error envelope', async () => {
    const conversationId = await newConversation(ownerA.agent);
    const path = `/api/v1/sandbox/conversations/${conversationId}/media`;
    const spoofed = await ownerA.agent
      .post(path)
      .attach('file', Buffer.from('<svg onload=alert(1)>'), {
        filename: 'x.png',
        contentType: 'image/png',
      });
    expect(spoofed.status).toBe(400);
    const tooBig = await ownerA.agent
      .post(path)
      .attach('file', Buffer.concat([WEBM, Buffer.alloc(10 * 1024 * 1024)]), {
        filename: 'big.webm',
        contentType: 'audio/webm',
      });
    expect(tooBig.status).toBe(413);
    await ownerA.agent.post(path).field('text', 'no file').expect(400);
    // Foreign conversation id → 404 (and the uploaded blob is cleaned up).
    const foreign = await ownerB.agent
      .post(path)
      .attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });
    expect(foreign.status).toBe(404);
  });
});

describe('Onboarding concierge', () => {
  it('tracks completion idempotently per user', async () => {
    const before = OnboardingStatusSchema.parse(
      (await ownerA.agent.get('/api/v1/onboarding/status').expect(200)).body,
    );
    expect(before).toEqual({ completed: false, completedAt: null });
    const done = OnboardingStatusSchema.parse(
      (await ownerA.agent.post('/api/v1/onboarding/complete').expect(200)).body,
    );
    expect(done.completed).toBe(true);
    const again = OnboardingStatusSchema.parse(
      (await ownerA.agent.post('/api/v1/onboarding/complete').expect(200)).body,
    );
    expect(again.completedAt).toBe(done.completedAt);
    // Per user: the agent of the same tenant has not completed it.
    const agentStatus = OnboardingStatusSchema.parse(
      (await agentA.agent.get('/api/v1/onboarding/status').expect(200)).body,
    );
    expect(agentStatus.completed).toBe(false);
    const audits = await withTenantContext(ownerA.me.tenant.id, (tx) =>
      tx.auditLog.count({ where: { action: 'onboarding.completed' } }),
    );
    expect(audits).toBe(1);
  });

  it('serves cached narration audio: MISS then HIT', async () => {
    const first = await ownerA.agent.get('/api/v1/onboarding/audio/hy/1').buffer(true);
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('audio/wav');
    expect(first.headers['cache-control']).toBe('private, max-age=86400');
    const second = await ownerB.agent.get('/api/v1/onboarding/audio/hy/1').buffer(true);
    expect(second.status).toBe(200);
    expect(second.headers['x-audio-cache']).toBe('HIT');
    expect(bytesOf(second).equals(bytesOf(first))).toBe(true);
    expect(await storage.headObject('system/onboarding/v1/mock/hy-step-1.audio')).not.toBeNull();
    await ownerA.agent.get('/api/v1/onboarding/audio/fr/1').expect(404);
    await ownerA.agent.get('/api/v1/onboarding/audio/en/5').expect(404);
  });
});

describe('Engagement processors (DB-backed)', () => {
  const sent: EngagementMessage[] = [];
  const dispatcher: EngagementDispatcher = {
    dispatch(message) {
      sent.push(message);
      return Promise.resolve({ delivery: message.isSandbox ? 'sandbox' : 'log' });
    },
  };

  async function inquiry(
    text: string,
  ): Promise<{ conversationId: string; messageId: string; at: Date }> {
    const conversationId = await newConversation(ownerA.agent);
    const res = await ownerA.agent
      .post(`/api/v1/sandbox/conversations/${conversationId}/messages`)
      .send({ body: text })
      .expect(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    return {
      conversationId,
      messageId: body.userMessage.id,
      at: new Date(body.userMessage.createdAt),
    };
  }

  it('Smart Follow-Up fires once for an unbooked inquiry and lands in the sandbox chat', async () => {
    const { conversationId, messageId, at } = await inquiry('How much is a keratin treatment?');
    const payload = {
      kind: 'follow_up' as const,
      tenantId: ownerA.me.tenant.id,
      conversationId,
      triggerMessageId: messageId,
      triggerAt: at.toISOString(),
      correlationId: 'followup-test',
    };
    const first = await processFollowUpJob(payload, { dispatcher });
    expect(first).toEqual({ status: 'sent', delivery: 'sandbox' });
    expect(sent.at(-1)).toMatchObject({ kind: 'follow_up', conversationId, locale: 'en' });
    const second = await processFollowUpJob(payload, { dispatcher });
    expect(second).toEqual({ status: 'skipped', reason: 'already_sent' });

    const messages = await withTenantContext(ownerA.me.tenant.id, (tx) =>
      tx.message.findMany({ where: { conversationId }, orderBy: { createdAt: 'asc' } }),
    );
    expect(messages.at(-1)?.body).toBe(sent.at(-1)?.text);
    const actions = await withTenantContext(ownerA.me.tenant.id, (tx) =>
      tx.auditLog.findMany({ where: { resourceId: conversationId }, select: { action: true } }),
    );
    expect(actions.map((a) => a.action).sort()).toEqual([
      'engagement.followup.claimed',
      'engagement.followup.sent',
    ]);
  });

  it('Smart Follow-Up skips when the customer replied, and retries after a failed dispatch', async () => {
    const replied = await inquiry('What are your prices?');
    await ownerA.agent
      .post(`/api/v1/sandbox/conversations/${replied.conversationId}/messages`)
      .send({ body: 'Thanks!' })
      .expect(200);
    expect(
      await processFollowUpJob(
        {
          kind: 'follow_up',
          tenantId: ownerA.me.tenant.id,
          conversationId: replied.conversationId,
          triggerMessageId: replied.messageId,
          triggerAt: replied.at.toISOString(),
          correlationId: 'followup-replied',
        },
        { dispatcher },
      ),
    ).toEqual({ status: 'skipped', reason: 'replied' });

    const flaky = await inquiry('Do you have availability tomorrow?');
    const payload = {
      kind: 'follow_up' as const,
      tenantId: ownerA.me.tenant.id,
      conversationId: flaky.conversationId,
      triggerMessageId: flaky.messageId,
      triggerAt: flaky.at.toISOString(),
      correlationId: 'followup-flaky',
    };
    const failing: EngagementDispatcher = {
      dispatch: () => Promise.reject(new Error('channel down')),
    };
    await expect(processFollowUpJob(payload, { dispatcher: failing })).rejects.toThrow(
      'channel down',
    );
    expect(await processFollowUpJob(payload, { dispatcher })).toMatchObject({ status: 'sent' });

    const tooLate = await processFollowUpJob(
      { ...payload, triggerMessageId: randomUUID() },
      { dispatcher, now: () => new Date(Date.now() + 24 * 60 * 60 * 1000) },
    );
    expect(tooLate).toEqual({ status: 'skipped', reason: 'window_closed' });
  });

  it('Review Booster fires with reviewUrl for a CONFIRMED booking and skips when cancelled / moved', async () => {
    const tenantId = ownerA.me.tenant.id;
    await ownerA.agent
      .patch('/api/v1/ai-config')
      .send({ reviewUrl: 'https://g.page/r/aura-review' })
      .expect(200);
    const endAt = new Date('2026-12-14T10:00:00.000Z');
    const bookingId = await withTenantContext(tenantId, async (tx) => {
      const contact = await tx.contact.create({
        data: { tenantId, channelType: 'MANUAL', externalUserId: `review-${randomUUID()}` },
      });
      const resource = await tx.bookingResource.create({ data: { tenantId, name: 'Chair 1' } });
      const booking = await tx.booking.create({
        data: {
          tenantId,
          contactId: contact.id,
          resourceId: resource.id,
          status: 'CONFIRMED',
          startAt: new Date('2026-12-14T09:00:00.000Z'),
          endAt,
          idempotencyKey: `test:${randomUUID()}`,
        },
      });
      return booking.id;
    });
    const payload = {
      kind: 'review' as const,
      tenantId,
      bookingId,
      endAt: endAt.toISOString(),
      correlationId: 'review-test',
    };
    expect(
      await processReviewJob({ ...payload, endAt: '2026-12-14T11:00:00.000Z' }, { dispatcher }),
    ).toEqual({ status: 'skipped', reason: 'rescheduled' });
    expect(await processReviewJob(payload, { dispatcher })).toEqual({
      status: 'sent',
      delivery: 'log',
    });
    expect(sent.at(-1)?.text).toContain('https://g.page/r/aura-review');
    expect(await processReviewJob(payload, { dispatcher })).toEqual({
      status: 'skipped',
      reason: 'already_sent',
    });
    await withTenantContext(tenantId, (tx) =>
      tx.booking.update({ where: { id: bookingId }, data: { status: 'CANCELLED' } }),
    );
    expect(await processReviewJob(payload, { dispatcher })).toEqual({
      status: 'skipped',
      reason: 'not_confirmed',
    });
  });
});

describe('cleanup guard', () => {
  it('keeps users clean (onboarding column is per user)', async () => {
    const user = await prisma.user.findUnique({
      where: { id: ownerA.me.user.id },
      select: { onboardingCompletedAt: true },
    });
    expect(user?.onboardingCompletedAt).toBeInstanceOf(Date);
  });
});
