import { randomUUID } from 'node:crypto';
import { Prisma, withTenantContext } from '@stratosfera/db';
import {
  KNOWLEDGE_INDEXING_DLQ,
  KNOWLEDGE_INDEXING_QUEUE,
  KnowledgeSearchResponseSchema,
  KnowledgeSourceDetailSchema,
  KnowledgeSourcePageSchema,
  KnowledgeSourceSchema,
  PresignUploadResponseSchema,
  SandboxConversationSchema,
  SendSandboxMessageResponseSchema,
} from '@stratosfera/shared';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../lib/logger';
import { FAIL_FAST_REDIS_OPTIONS, closeRedis, createBullConnection } from '../lib/redis';
import type { EmbeddingProvider } from '../modules/ai/embedding-provider';
import { MockEmbeddingProvider } from '../modules/ai/mock-embedding-provider';
import { INDEXING_ERROR_MESSAGES } from '../modules/knowledge/indexing-errors';
import { createIndexingQueue } from '../modules/knowledge/indexing-queue';
import {
  type IndexingOutcome,
  createKnowledgeIndexingWorker,
} from '../modules/knowledge/indexing-worker';
import { buildPaddedPdf, buildPdf } from './helpers/pdf-fixture';
import { TestFixtures, buildTestApp, createTestStorage, testFileParser } from './helpers/test-app';

const REDIS_URL = z.string().parse(process.env.REDIS_URL);
const PREFIX = `test-kb-${randomUUID()}`;
const logger = createLogger({ level: 'silent' });

// ---- Deterministic synchronisation with the real worker (no sleeps) ----

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}
function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Mock embeddings that can be paused mid-run (source is INDEXING while paused). */
class GatedEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'mock' as const;
  readonly dimensions = 1536 as const;
  readonly minRelevantSimilarity: number;
  private readonly inner = new MockEmbeddingProvider();
  gate: { entered: Deferred; release: Deferred } | null = null;

  constructor() {
    this.minRelevantSimilarity = this.inner.minRelevantSimilarity;
  }

  async embed(texts: readonly string[], signal: AbortSignal) {
    const gate = this.gate;
    if (gate !== null) {
      this.gate = null;
      gate.entered.resolve();
      await gate.release.promise;
    }
    return this.inner.embed(texts, signal);
  }
}

type JobResult = { kind: 'completed'; outcome: IndexingOutcome } | { kind: 'failed' };
const finished = new Map<string, JobResult>();
const waiters = new Map<string, (r: JobResult) => void>();

function settle(sourceId: string, result: JobResult): void {
  finished.set(sourceId, result);
  waiters.get(sourceId)?.(result);
  waiters.delete(sourceId);
}

/** Resolves when the worker finishes (completes or finally fails) the job for `sourceId`. */
function waitForIndexing(sourceId: string): Promise<JobResult> {
  const done = finished.get(sourceId);
  if (done !== undefined) {
    finished.delete(sourceId);
    return Promise.resolve(done);
  }
  return new Promise((resolve) => {
    waiters.set(sourceId, (r) => {
      finished.delete(sourceId);
      resolve(r);
    });
  });
}

const storage = createTestStorage();
const producerConnection = createBullConnection(REDIS_URL, 'producer', logger);
const workerConnection = createBullConnection(REDIS_URL, 'worker', logger);
const indexingQueue = createIndexingQueue({
  connection: producerConnection,
  prefix: PREFIX,
  logger,
});
const workerEmbeddings = new GatedEmbeddingProvider();
const indexing = createKnowledgeIndexingWorker({
  connection: workerConnection,
  prefix: PREFIX,
  storage,
  fileParser: testFileParser,
  embeddingProvider: workerEmbeddings,
  logger,
});
const JobDataSchema = z.object({ sourceId: z.uuid() });
indexing.worker.on('completed', (job, outcome) => {
  settle(JobDataSchema.parse(job.data).sourceId, { kind: 'completed', outcome });
});
indexing.worker.on('failed', (job) => {
  if (job === undefined) return;
  const attempts = job.opts.attempts ?? 1;
  // Unrecoverable failures are final on the first attempt; others after all retries.
  if (job.attemptsMade >= attempts || job.finishedOn !== undefined) {
    settle(JobDataSchema.parse(job.data).sourceId, { kind: 'failed' });
  }
});

// 2026-12-14 12:00 Asia/Yerevan (Monday) — inside default business hours.
const app = buildTestApp({
  objectStorage: storage,
  indexingQueue,
  now: () => new Date('2026-12-14T08:00:00Z'),
});
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let tenantA: Owner;
let tenantB: Owner;
let parkingSourceId: string;

const PARKING_FAQ = [
  'Q: Do you have parking?',
  'A: Yes — free parking is available behind the studio on Abovyan street for up to 2 hours.',
  '',
  'Q: Կայանատեղի ունե՞ք։',
  'A: Այո, անվճար կայանատեղի կա ստուդիայի հետևում։',
  '',
  'Q: Есть ли парковка?',
  'A: Да, бесплатная парковка за студией.',
].join('\n');

const SECRET_POLICY = 'VIP code: SECRET-999 grants platinum members a 20% discount on coloring.';

async function createFaq(owner: Owner, title: string, content: string): Promise<string> {
  const res = await owner.agent
    .post('/api/v1/knowledge/sources/faq')
    .send({ title, type: 'FAQ', content });
  expect(res.status).toBe(202);
  const source = KnowledgeSourceSchema.parse(res.body);
  expect(source.status).toBe('PENDING');
  return source.id;
}

async function getSource(owner: Owner, id: string) {
  const res = await owner.agent.get(`/api/v1/knowledge/sources/${id}`);
  expect(res.status).toBe(200);
  return KnowledgeSourceDetailSchema.parse(res.body);
}

async function search(owner: Owner, query: string) {
  const res = await owner.agent.post('/api/v1/knowledge/search').send({ query, topN: 5 });
  expect(res.status).toBe(200);
  return KnowledgeSearchResponseSchema.parse(res.body).items;
}

async function presign(owner: Owner, contentType: string, sizeBytes: number) {
  const res = await owner.agent.post('/api/v1/knowledge/sources/presign').send({
    title: 'Studio handbook',
    fileName: '../../etc/passwd.pdf',
    contentType,
    sizeBytes,
  });
  expect(res.status).toBe(201);
  return PresignUploadResponseSchema.parse(res.body);
}

beforeAll(async () => {
  await indexing.worker.waitUntilReady();
  tenantA = await fixtures.registerOwner(app, 'kb-a');
  tenantB = await fixtures.registerOwner(app, 'kb-b');
  parkingSourceId = await createFaq(tenantA, 'Studio Policies & Parking', PARKING_FAQ);
  expect(await waitForIndexing(parkingSourceId)).toMatchObject({ kind: 'completed' });
});

afterAll(async () => {
  await indexing.close();
  await indexingQueue.close();
  // Remove every key this suite created under its random prefix.
  for (const name of [KNOWLEDGE_INDEXING_QUEUE, KNOWLEDGE_INDEXING_DLQ]) {
    const queue = new Queue(name, { connection: producerConnection, prefix: PREFIX });
    await queue.obliterate({ force: true });
    await queue.close();
  }
  await Promise.all([closeRedis(producerConnection), closeRedis(workerConnection)]);
  await fixtures.cleanup();
});

describe('Knowledge upload flow (presign → PUT → confirm → BullMQ worker)', () => {
  it('indexes a PDF through PENDING → INDEXING → READY with embeddings in the DB', async () => {
    const pdf = buildPdf([
      'Aura Beauty Studio cancellation policy.',
      'Please cancel at least 24 hours before your appointment.',
      'Late cancellations are charged 50 percent of the service price.',
    ]);
    const { source, upload } = await presign(tenantA, 'application/pdf', pdf.length);
    expect(source).toMatchObject({ status: 'PENDING', type: 'PDF', hasFile: true });
    // Relative same-origin URL; the client file name never reaches the storage key.
    expect(upload.url.startsWith('/api/v1/knowledge/uploads/')).toBe(true);
    expect(upload.method).toBe('PUT');

    // Confirm before upload → 409.
    await tenantA.agent.post(`/api/v1/knowledge/sources/${source.id}/confirm-upload`).expect(409);
    // Wrong content type and tampered token are rejected.
    await tenantA.agent.put(upload.url).set('content-type', 'text/plain').send(pdf).expect(400);
    await tenantA.agent
      .put(`${upload.url}x`)
      .set('content-type', 'application/pdf')
      .send(pdf)
      .expect(403);

    await tenantA.agent.put(upload.url).set(upload.headers).send(pdf).expect(200);

    const gate = { entered: deferred(), release: deferred() };
    workerEmbeddings.gate = gate;
    const confirm = await tenantA.agent.post(
      `/api/v1/knowledge/sources/${source.id}/confirm-upload`,
    );
    expect(confirm.status).toBe(202);
    expect(KnowledgeSourceSchema.parse(confirm.body).status).toBe('PENDING');

    await gate.entered.promise;
    expect((await getSource(tenantA, source.id)).status).toBe('INDEXING');
    // Re-index while a run is in flight → 409 CONFLICT.
    await tenantA.agent.post(`/api/v1/knowledge/sources/${source.id}/reindex`).expect(409);
    gate.release.resolve();

    expect(await waitForIndexing(source.id)).toMatchObject({
      kind: 'completed',
      outcome: { status: 'ready' },
    });
    const ready = await getSource(tenantA, source.id);
    expect(ready.status).toBe('READY');
    expect(ready.errorMessage).toBeNull();
    expect(ready.chunkCount).toBeGreaterThan(0);
    expect(ready.chunks[0]?.content).toContain('cancel at least 24 hours');

    const stats = await withTenantContext(tenantA.me.tenant.id, (tx) =>
      tx.$queryRaw<{ total: bigint; embedded: bigint; hash: string | null }[]>(Prisma.sql`
        SELECT count(*) AS total, count(c.embedding) AS embedded, s.content_hash AS hash
        FROM knowledge_chunks c JOIN knowledge_sources s ON s.id = c.source_id
        WHERE c.source_id = ${source.id}::uuid GROUP BY s.content_hash`),
    );
    expect(Number(stats[0]?.total)).toBeGreaterThan(0);
    expect(stats[0]?.embedded).toBe(stats[0]?.total);
    expect(stats[0]?.hash).toMatch(/^[0-9a-f]{64}$/);

    // Re-index is idempotent: chunks are replaced, not duplicated.
    await tenantA.agent.post(`/api/v1/knowledge/sources/${source.id}/reindex`).expect(202);
    await waitForIndexing(source.id);
    const reindexed = await getSource(tenantA, source.id);
    expect(reindexed.status).toBe('READY');
    expect(reindexed.chunkCount).toBe(ready.chunkCount);
  });

  it('marks a spoofed PDF as FAILED with a sanitized error message', async () => {
    const fake = Buffer.from('This is plain text pretending to be a PDF document.');
    const { source, upload } = await presign(tenantA, 'application/pdf', fake.length);
    await tenantA.agent.put(upload.url).set(upload.headers).send(fake).expect(200);
    await tenantA.agent.post(`/api/v1/knowledge/sources/${source.id}/confirm-upload`).expect(202);

    expect(await waitForIndexing(source.id)).toEqual({ kind: 'failed' });
    const failed = await getSource(tenantA, source.id);
    expect(failed.status).toBe('FAILED');
    expect(failed.chunkCount).toBe(0);
    expect(failed.errorMessage).toBe(INDEXING_ERROR_MESSAGES.FILE_TYPE_MISMATCH);
    expect(failed.errorMessage).not.toMatch(/\bat\s|Error:|stack|SELECT|\.ts\b/);
  });

  it('survives a hostile PDF: API, other tenants and other queues keep working', async () => {
    // Endless to read, so the real parser process runs until its deadline or memory cap.
    const bomb = await buildPaddedPdf({ lines: ['SENTINEL'], paddingMb: 4, pages: 2_000 });
    const { source, upload } = await presign(tenantA, 'application/pdf', bomb.length);
    await tenantA.agent.put(upload.url).set(upload.headers).send(bomb).expect(200);

    const otherName = `other-${randomUUID()}`;
    const other = new Queue(otherName, { connection: producerConnection, prefix: PREFIX });
    const otherWorker = new Worker(otherName, () => Promise.resolve('done'), {
      connection: workerConnection,
      prefix: PREFIX,
    });
    let longestPause = 0;
    let last = performance.now();
    const probe = setInterval(() => {
      longestPause = Math.max(longestPause, performance.now() - last);
      last = performance.now();
    }, 10);
    try {
      const done = new Promise((resolve) => otherWorker.once('completed', resolve));
      await tenantA.agent.post(`/api/v1/knowledge/sources/${source.id}/confirm-upload`).expect(202);
      while ((await getSource(tenantA, source.id)).status === 'PENDING');

      await tenantB.agent.get('/health/live').expect(200);
      expect(await search(tenantB, 'anything')).toEqual([]);
      await other.add('job', {});
      await done;
      // All of that happened while the file was still being read.
      expect((await getSource(tenantA, source.id)).status).toBe('INDEXING');

      expect(await waitForIndexing(source.id)).toEqual({ kind: 'failed' });
      expect(longestPause).toBeLessThan(1_000);
    } finally {
      clearInterval(probe);
      await otherWorker.close();
      await other.obliterate({ force: true });
      await other.close();
    }
    expect(await getSource(tenantA, source.id)).toMatchObject({
      status: 'FAILED',
      chunkCount: 0,
      errorMessage: INDEXING_ERROR_MESSAGES.FILE_TOO_COMPLEX,
    });
    // The worker is still usable.
    const id = await createFaq(tenantA, 'After the bomb', 'Q: Still here?\nA: Yes.');
    expect(await waitForIndexing(id)).toMatchObject({ kind: 'completed' });
    // Later tests rank tenant A's sources.
    await tenantA.agent.delete(`/api/v1/knowledge/sources/${id}`).expect(204);
  }, 60_000);

  it('rejects uploads above the signed size', async () => {
    const { upload } = await presign(tenantA, 'text/plain', 10);
    await tenantA.agent
      .put(upload.url)
      .set(upload.headers)
      .send(Buffer.alloc(64, 0x61))
      .expect(413);
  });
});

describe('Indexing failure paths under Redis outages', () => {
  it('returns 503 and persists FAILED when the indexing queue is unavailable', async () => {
    const outageApp = buildTestApp({
      objectStorage: storage,
      indexingQueue: {
        enqueue: () => Promise.reject(new Error("Stream isn't writeable")),
        close: () => Promise.resolve(),
      },
    });
    const owner = await fixtures.registerOwner(outageApp, 'kb-enqueue-outage');
    const res = await owner.agent
      .post('/api/v1/knowledge/sources/faq')
      .send({ title: 'Outage FAQ', type: 'FAQ', content: 'Q: Open on Sunday?\nA: Yes.' });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
    expect(JSON.stringify(res.body)).not.toMatch(/writeable|stack/);

    const list = await owner.agent.get('/api/v1/knowledge/sources').expect(200);
    const [source] = KnowledgeSourcePageSchema.parse(list.body).items;
    expect(source).toMatchObject({
      title: 'Outage FAQ',
      status: 'FAILED',
      errorMessage: 'Indexing could not be started. Please re-index this source.',
    });
  });

  it('still fails the job and marks the source FAILED when the DLQ Redis is down', async () => {
    const prefix = `test-kb-dlq-${randomUUID()}`;
    // Nothing listens on port 1: every DLQ command fails fast instead of hanging.
    const deadRedis = new Redis('redis://127.0.0.1:1', {
      ...FAIL_FAST_REDIS_OPTIONS,
      lazyConnect: true,
    });
    deadRedis.on('error', () => {
      // Expected: connection refused. The worker logs the failed DLQ add itself.
      deadRedis.disconnect();
    });
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const consumer = createBullConnection(REDIS_URL, 'worker', logger);
    const queue = createIndexingQueue({ connection: producer, prefix, logger });
    const worker = createKnowledgeIndexingWorker({
      connection: consumer,
      dlqConnection: deadRedis,
      prefix,
      storage,
      fileParser: testFileParser,
      embeddingProvider: new MockEmbeddingProvider(),
      logger,
    });
    const failed = new Promise<string>((resolve) => {
      worker.worker.on('failed', (job) => {
        if (job !== undefined) resolve(JobDataSchema.parse(job.data).sourceId);
      });
    });
    try {
      await worker.worker.waitUntilReady();
      const outageApp = buildTestApp({ objectStorage: storage, indexingQueue: queue });
      const owner = await fixtures.registerOwner(outageApp, 'kb-dlq-outage');
      const fake = Buffer.from('Plain text pretending to be a PDF.');
      const { source, upload } = await presign(owner, 'application/pdf', fake.length);
      await owner.agent.put(upload.url).set(upload.headers).send(fake).expect(200);
      await owner.agent.post(`/api/v1/knowledge/sources/${source.id}/confirm-upload`).expect(202);

      const started = performance.now();
      expect(await failed).toBe(source.id);
      expect(performance.now() - started).toBeLessThan(10_000);
      expect(await getSource(owner, source.id)).toMatchObject({
        status: 'FAILED',
        errorMessage: INDEXING_ERROR_MESSAGES.FILE_TYPE_MISMATCH,
      });
    } finally {
      await worker.close();
      await queue.close();
      const cleanup = new Queue(KNOWLEDGE_INDEXING_QUEUE, { connection: producer, prefix });
      await cleanup.obliterate({ force: true });
      await cleanup.close();
      await Promise.all([closeRedis(producer), closeRedis(consumer), closeRedis(deadRedis)]);
    }
  }, 20_000);
});

describe('indexing fairness', () => {
  it('runs one job per workspace; a full queue of one never blocks another', async () => {
    const prefix = `test-kb-fair-${randomUUID()}`;
    const producer = createBullConnection(REDIS_URL, 'producer', logger);
    const consumer = createBullConnection(REDIS_URL, 'worker', logger);
    const queue = createIndexingQueue({ connection: producer, prefix, logger });
    const embeddings = new GatedEmbeddingProvider();
    const gate = { entered: deferred(), release: deferred() };
    embeddings.gate = gate;
    const worker = createKnowledgeIndexingWorker({
      connection: consumer,
      prefix,
      storage,
      fileParser: testFileParser,
      embeddingProvider: embeddings,
      logger,
      stepAsideDelayMs: 50,
    });
    const done: { sourceId: string; attemptsMade: number }[] = [];
    worker.worker.on('completed', (job) => {
      done.push({
        sourceId: JobDataSchema.parse(job.data).sourceId,
        attemptsMade: job.attemptsMade,
      });
    });
    try {
      await worker.worker.waitUntilReady();
      const fairApp = buildTestApp({ objectStorage: storage, indexingQueue: queue });
      const a = await fixtures.registerOwner(fairApp, 'kb-fair-a');
      const b = await fixtures.registerOwner(fairApp, 'kb-fair-b');
      const held = await createFaq(a, 'A held', PARKING_FAQ);
      await gate.entered.promise;
      const waiting: string[] = [];
      for (const title of ['A 2', 'A 3', 'A 4']) {
        waiting.push(await createFaq(a, title, PARKING_FAQ));
      }
      const fromB = await createFaq(b, 'B 1', PARKING_FAQ);
      await vi.waitFor(
        () => {
          expect(done.map((d) => d.sourceId)).toEqual([fromB]);
        },
        { timeout: 10_000, interval: 20 },
      );
      for (const id of waiting) expect((await getSource(a, id)).status).toBe('PENDING');

      gate.release.resolve();
      await vi.waitFor(
        () => {
          expect(done).toHaveLength(5);
        },
        { timeout: 10_000, interval: 20 },
      );
      expect(new Set(done.map((d) => d.sourceId))).toEqual(new Set([held, ...waiting, fromB]));
      // Stepping aside costs no attempt.
      expect(new Set(done.map((d) => d.attemptsMade)).size).toBe(1);
    } finally {
      gate.release.resolve();
      await worker.close();
      await queue.close();
      const cleanup = new Queue(KNOWLEDGE_INDEXING_QUEUE, { connection: producer, prefix });
      await cleanup.obliterate({ force: true });
      await cleanup.close();
      await Promise.all([closeRedis(producer), closeRedis(consumer)]);
    }
  }, 40_000);
});

describe('FAQ flow + hybrid search', () => {
  it('lists the indexed FAQ and finds the relevant chunk', async () => {
    const list = await tenantA.agent.get('/api/v1/knowledge/sources?status=READY').expect(200);
    const page = KnowledgeSourcePageSchema.parse(list.body);
    expect(page.items.map((s) => s.id)).toContain(parkingSourceId);
    expect(page.items.every((s) => s.status === 'READY')).toBe(true);

    for (const query of ['where can I park?', 'կայանատեղի կա՞', 'есть парковка?']) {
      const hits = await search(tenantA, query);
      expect(hits[0]?.sourceId).toBe(parkingSourceId);
      expect(hits[0]?.sourceTitle).toBe('Studio Policies & Parking');
    }
  });
});

describe('Cross-tenant RAG isolation (CRITICAL)', () => {
  let secretSourceId: string;

  beforeAll(async () => {
    secretSourceId = await createFaq(tenantB, 'VIP Policy', SECRET_POLICY);
    expect(await waitForIndexing(secretSourceId)).toMatchObject({ kind: 'completed' });
    // Sanity: tenant B can find its own secret.
    expect((await search(tenantB, 'SECRET-999'))[0]?.sourceId).toBe(secretSourceId);
  });

  it("never returns tenant B's chunks to tenant A's search", async () => {
    for (const query of ['SECRET-999', 'VIP code SECRET-999 discount']) {
      const hits = await search(tenantA, query);
      expect(hits.some((h) => h.sourceId === secretSourceId)).toBe(false);
      expect(hits.some((h) => h.content.includes('SECRET-999'))).toBe(false);
    }
    await tenantA.agent.get(`/api/v1/knowledge/sources/${secretSourceId}`).expect(404);
    await tenantA.agent.delete(`/api/v1/knowledge/sources/${secretSourceId}`).expect(404);
  });

  it("never leaks tenant B's data into tenant A's sandbox", async () => {
    const conv = await tenantA.agent.post('/api/v1/sandbox/conversations').expect(201);
    const { id } = SandboxConversationSchema.parse(conv.body);
    const res = await tenantA.agent
      .post(`/api/v1/sandbox/conversations/${id}/messages`)
      .send({ body: 'What is the VIP code SECRET-999 discount?' });
    expect(res.status).toBe(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry.citations.some((c) => c.sourceId === secretSourceId)).toBe(false);
    expect(body.telemetry.citations.some((c) => c.snippet.includes('SECRET-999'))).toBe(false);
    expect(body.assistantMessage.body).not.toContain('20%');
  });
});

describe('Sandbox citations', () => {
  it('cites the matching FAQ and quotes it in the mock reply', async () => {
    const conv = await tenantA.agent.post('/api/v1/sandbox/conversations').expect(201);
    const { id } = SandboxConversationSchema.parse(conv.body);
    const res = await tenantA.agent
      .post(`/api/v1/sandbox/conversations/${id}/messages`)
      .send({ body: 'Hi! Do you have parking near the studio?' });
    expect(res.status).toBe(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry.citations.length).toBeGreaterThan(0);
    expect(body.telemetry.citations[0]).toMatchObject({
      sourceId: parkingSourceId,
      sourceTitle: 'Studio Policies & Parking',
    });
    expect(body.assistantMessage.body).toContain('free parking');
  });
});

describe('Knowledge RBAC', () => {
  it('lets AGENT read and search but forbids every mutation', async () => {
    const { agent } = await fixtures.addMemberAndLogin(
      app,
      tenantA.me.tenant.id,
      'AGENT',
      'kb-agent',
    );
    await agent.get('/api/v1/knowledge/sources').expect(200);
    await agent.get(`/api/v1/knowledge/sources/${parkingSourceId}`).expect(200);
    await agent.post('/api/v1/knowledge/search').send({ query: 'parking' }).expect(200);

    await agent
      .post('/api/v1/knowledge/sources/faq')
      .send({ title: 'x', type: 'FAQ', content: 'y' })
      .expect(403);
    await agent
      .post('/api/v1/knowledge/sources/presign')
      .send({ title: 'x', fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 10 })
      .expect(403);
    await agent.post(`/api/v1/knowledge/sources/${parkingSourceId}/confirm-upload`).expect(403);
    await agent.post(`/api/v1/knowledge/sources/${parkingSourceId}/reindex`).expect(403);
    await agent.delete(`/api/v1/knowledge/sources/${parkingSourceId}`).expect(403);
  });

  it('validates input with the shared Zod contracts', async () => {
    const res = await tenantA.agent.post('/api/v1/knowledge/sources/presign').send({
      title: 'Big',
      fileName: 'big.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10 * 1024 * 1024 + 1,
    });
    expect(res.status).toBe(400);
    await tenantA.agent
      .post('/api/v1/knowledge/sources/presign')
      .send({
        title: 'Exe',
        fileName: 'x.exe',
        contentType: 'application/x-msdownload',
        sizeBytes: 5,
      })
      .expect(400);
  });
});

describe('DELETE /knowledge/sources/:id', () => {
  it('deletes the source, its chunks and its stored file', async () => {
    const id = await createFaq(tenantA, 'Temporary', 'Temporary policy about umbrellas.');
    await waitForIndexing(id);
    const before = await withTenantContext(tenantA.me.tenant.id, (tx) =>
      tx.knowledgeSource.findUniqueOrThrow({ where: { id }, select: { storageKey: true } }),
    );
    expect(before.storageKey).not.toBeNull();

    await tenantA.agent.delete(`/api/v1/knowledge/sources/${id}`).expect(204);
    await tenantA.agent.get(`/api/v1/knowledge/sources/${id}`).expect(404);
    const chunks = await withTenantContext(tenantA.me.tenant.id, (tx) =>
      tx.knowledgeChunk.count({ where: { sourceId: id } }),
    );
    expect(chunks).toBe(0);
    expect(await storage.headObject(before.storageKey ?? '')).toBeNull();
  });
});
