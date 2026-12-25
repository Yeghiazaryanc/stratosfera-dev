import { withTenantContext } from '@stratosfera/db';
import {
  ApplyTemplateResponseSchema,
  ErrorResponseSchema,
  IndexingJobPayloadSchema,
  type IndexingJobPayload,
  type KbDocument,
  KbDocumentResponseSchema,
  KbPreviewResponseSchema,
  KnowledgeSearchResponseSchema,
  KnowledgeSourcePageSchema,
  KnowledgeSourceSchema,
  containsPlaceholder,
  getSubTemplate,
} from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { insertChunkRows } from '../modules/knowledge/chunk-writer';
import { processIndexingJob } from '../modules/knowledge/indexing-worker';
import {
  TestFixtures,
  buildTestApp,
  createRecordingQueue,
  createTestStorage,
  testFileParser,
} from './helpers/test-app';

const logger = createLogger({ level: 'silent' });
const storage = createTestStorage();
const embeddingProvider = new MockEmbeddingProvider();
const indexingQueue = createRecordingQueue();
const app = buildTestApp({ objectStorage: storage, indexingQueue, embeddingProvider });
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Member = Awaited<ReturnType<TestFixtures['addMemberAndLogin']>>;

let owner: Owner;
let agent: Member;
let other: Owner;
let sourceId: string;

const DENTAL = getSubTemplate('dental');
const PROMO = DENTAL.locales.en.kb.sections.flatMap((s) => s.lines).find((l) => l.kind === 'promo');

/** Takes (and clears) every queued indexing payload. */
function takeJobs(): IndexingJobPayload[] {
  const jobs = indexingQueue.payloads.map((p) => IndexingJobPayloadSchema.parse(p));
  indexingQueue.payloads.length = 0;
  return jobs;
}

function runJob(job: IndexingJobPayload) {
  return processIndexingJob(
    { storage, fileParser: testFileParser, embeddingProvider, logger },
    job,
  );
}

async function source(id = sourceId) {
  const res = await owner.agent.get('/api/v1/knowledge/sources').expect(200);
  const found = KnowledgeSourcePageSchema.parse(res.body).items.find((s) => s.id === id);
  if (found === undefined) throw new Error('source not listed');
  return found;
}

async function preview(id = sourceId) {
  const res = await owner.agent.get(`/api/v1/knowledge/sources/${id}/preview`).expect(200);
  return KbPreviewResponseSchema.parse(res.body);
}

async function chunkText(id = sourceId): Promise<string> {
  const rows = await withTenantContext(owner.me.tenant.id, (tx) =>
    tx.knowledgeChunk.findMany({
      where: { sourceId: id },
      orderBy: { chunkIndex: 'asc' },
      select: { content: true },
    }),
  );
  return rows.map((r) => r.content).join('\n\n');
}

async function getDocument() {
  const res = await owner.agent.get(`/api/v1/knowledge/sources/${sourceId}/document`).expect(200);
  return KbDocumentResponseSchema.parse(res.body);
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'kbdoc');
  agent = await fixtures.addMemberAndLogin(app, owner.me.tenant.id, 'AGENT', 'kbdoc-agent');
  other = await fixtures.registerOwner(app, 'kbdoc-other');
  const applied = ApplyTemplateResponseSchema.parse(
    (
      await owner.agent
        .post('/api/v1/templates/dental/apply')
        .send({ mode: 'replace', locale: 'en' })
        .expect(200)
    ).body,
  );
  sourceId = applied.knowledgeSourceId;
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('structured template documents', () => {
  it('lists the template source as editable, READY and up to date', async () => {
    expect(await source()).toMatchObject({
      status: 'READY',
      editable: true,
      templateKey: 'dental',
      locale: 'en',
      reindexPending: false,
    });
    expect((await source()).hiddenLineCount).toBeGreaterThan(0);
  });

  it('preview text is exactly what is indexed', async () => {
    const p = await preview();
    expect(p.upToDate).toBe(true);
    expect(p.text).toBe(await chunkText());
    expect(containsPlaceholder(p.text)).toBe(false);
    expect(p.hiddenCount).toBeGreaterThan(0);
  });

  it('toggling a promo keeps the source READY (old chunks serve) until the swap', async () => {
    expect(PROMO).toBeDefined();
    if (PROMO === undefined) return;
    const before = await chunkText();
    const res = await owner.agent
      .patch(`/api/v1/knowledge/sources/${sourceId}/lines/${PROMO.id}`)
      .send({ enabled: true })
      .expect(202);
    expect(KnowledgeSourceSchema.parse(res.body)).toMatchObject({
      status: 'READY',
      reindexPending: true,
    });
    // Zero downtime: the previous chunks still answer while the job is queued.
    expect(await chunkText()).toBe(before);
    expect((await preview()).upToDate).toBe(false);
    expect((await preview()).text).toContain(PROMO.text);

    const [job] = takeJobs();
    expect(job?.generation).toBe(2);
    if (job === undefined) return;
    expect(await runJob(job)).toMatchObject({ status: 'ready' });

    expect(await chunkText()).toContain(PROMO.text);
    expect(await source()).toMatchObject({ status: 'READY', reindexPending: false });
    const p = await preview();
    expect(p.upToDate).toBe(true);
    expect(p.text).toBe(await chunkText());
  });

  it('a stale job is skipped; the newest generation wins', async () => {
    const doc = await getDocument();
    const edited = (text: string): KbDocument => ({
      ...doc.document,
      sections: doc.document.sections.map((s, i) =>
        i === 0
          ? { ...s, lines: [...s.lines, { id: 'owner-note', text, kind: 'fact', enabled: true }] }
          : s,
      ),
    });
    await owner.agent
      .put(`/api/v1/knowledge/sources/${sourceId}/document`)
      .send({
        document: edited('We speak English and Armenian.'),
        expectedGeneration: doc.generation,
      })
      .expect(202);
    await owner.agent
      .put(`/api/v1/knowledge/sources/${sourceId}/document`)
      .send({
        document: edited('We speak English, Armenian and Russian.'),
        expectedGeneration: doc.generation + 1,
      })
      .expect(202);
    const [older, newer] = takeJobs();
    expect([older?.generation, newer?.generation]).toEqual([
      doc.generation + 1,
      doc.generation + 2,
    ]);
    if (older === undefined || newer === undefined) return;
    expect(await runJob(older)).toEqual({ status: 'skipped', reason: 'stale_generation' });
    expect(await runJob(newer)).toMatchObject({ status: 'ready' });
    const text = await chunkText();
    expect(text).toContain('English, Armenian and Russian');
    expect(text).not.toContain('English and Armenian.');
  });

  it('rejects a save based on a stale generation with 409', async () => {
    const doc = await getDocument();
    const res = await owner.agent
      .put(`/api/v1/knowledge/sources/${sourceId}/document`)
      .send({ document: doc.document, expectedGeneration: doc.generation - 1 });
    expect(res.status).toBe(409);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('CONFLICT');
    expect(takeJobs()).toHaveLength(0);
  });

  it('a document of only placeholders becomes READY with zero chunks', async () => {
    const doc = await getDocument();
    const onlyPlaceholders: KbDocument = {
      version: 1,
      sections: [
        {
          id: 'p',
          heading: '[Clinic Name]',
          lines: [
            { id: 'p1', text: 'Price: $[Price]', kind: 'fact', enabled: true },
            { id: 'p2', text: 'Address: [Insert address]', kind: 'fact', enabled: true },
          ],
        },
      ],
    };
    await owner.agent
      .put(`/api/v1/knowledge/sources/${sourceId}/document`)
      .send({ document: onlyPlaceholders, expectedGeneration: doc.generation })
      .expect(202);
    const [job] = takeJobs();
    if (job === undefined) throw new Error('no job');
    expect(await runJob(job)).toMatchObject({ status: 'ready', chunkCount: 0, hiddenLines: 2 });
    expect(await source()).toMatchObject({ status: 'READY', chunkCount: 0, hiddenLineCount: 2 });
    expect((await preview()).text).toBe('');
  });

  it('enforces RBAC and tenant isolation', async () => {
    const doc = await getDocument();
    const put = await agent.agent
      .put(`/api/v1/knowledge/sources/${sourceId}/document`)
      .send({ document: doc.document, expectedGeneration: doc.generation });
    expect(put.status).toBe(403);
    expect(
      (
        await agent.agent
          .patch(`/api/v1/knowledge/sources/${sourceId}/lines/x`)
          .send({ enabled: true })
      ).status,
    ).toBe(403);
    // Agents may read the preview.
    await agent.agent.get(`/api/v1/knowledge/sources/${sourceId}/preview`).expect(200);
    for (const path of ['document', 'preview']) {
      expect((await other.agent.get(`/api/v1/knowledge/sources/${sourceId}/${path}`)).status).toBe(
        404,
      );
    }
    expect(
      (
        await other.agent
          .put(`/api/v1/knowledge/sources/${sourceId}/document`)
          .send({ document: doc.document, expectedGeneration: doc.generation })
      ).status,
    ).toBe(404);
  });

  it('only promo lines can be toggled', async () => {
    const res = await owner.agent
      .patch(`/api/v1/knowledge/sources/${sourceId}/lines/p1`)
      .send({ enabled: false });
    expect(res.status).toBe(404);
  });
});

describe('sanitizing every knowledge source', () => {
  it('uploaded text drops placeholder lines and strips Free alternatives', async () => {
    const res = await owner.agent
      .post('/api/v1/knowledge/sources/faq')
      .send({
        title: 'Owner notes',
        type: 'MANUAL',
        content: 'Parking: Free (or $[Price])\nVIP room: $[Price]\nWe are open daily.',
      })
      .expect(202);
    const created = KnowledgeSourceSchema.parse(res.body);
    expect(created.editable).toBe(false);
    const [job] = takeJobs();
    if (job === undefined) throw new Error('no job');
    expect(await runJob(job)).toMatchObject({ status: 'ready', hiddenLines: 1 });
    const text = await chunkText(created.id);
    expect(text).toBe('Parking: Free\nWe are open daily.');
    // Preview is only for structured documents.
    expect((await owner.agent.get(`/api/v1/knowledge/sources/${created.id}/preview`)).status).toBe(
      409,
    );
  });

  it('retrieval never returns a raw placeholder chunk, even if one was stored', async () => {
    const tenantId = owner.me.tenant.id;
    const raw = 'Teeth whitening deluxe price: $[Price] per session';
    const { embeddings } = await embeddingProvider.embed([raw], AbortSignal.timeout(5_000));
    await withTenantContext(tenantId, async (tx) => {
      const legacy = await tx.knowledgeSource.create({
        data: { tenantId, title: 'Legacy upload', type: 'MANUAL', status: 'READY' },
      });
      await insertChunkRows(tx, { tenantId, sourceId: legacy.id, chunks: [raw], embeddings });
    });
    const res = await owner.agent
      .post('/api/v1/knowledge/search')
      .send({ query: 'Teeth whitening deluxe price per session', topN: 10 })
      .expect(200);
    const hits = KnowledgeSearchResponseSchema.parse(res.body).items;
    for (const hit of hits) expect(containsPlaceholder(hit.content)).toBe(false);
    expect(hits.some((h) => h.content === raw)).toBe(false);
  });
});
