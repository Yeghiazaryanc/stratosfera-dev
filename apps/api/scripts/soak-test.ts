/**
 * Load scenarios for the built images under the CPX11 limits (dev tool, never
 * shipped). Runs against `docker-compose.loadtest.yml` only: loopback targets,
 * throwaway data, no real keys. See docs/DEPLOYMENT.md.
 *
 *   tsx scripts/soak-test.ts [soak|s2|s3|s4|s5|s6]
 *
 *   soak  moderate traffic for SOAK_MINUTES (default 120), one parse a minute
 *   s2    mixed load, 200 live streams, hostile files in the API and the worker
 *   s3    5 AI replies with 12 MB media while the worker parses a large file
 *   s4    5 parallel 10 MB uploads during a parse
 *   s5    Redis filled to its limit, AOF rewrite, then 10,000 webhooks
 *   s6    SIGTERM to the API and the worker under load
 *
 * Recreate the containers before each scenario: `memory.peak` never goes down.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { PrismaClient } from '@stratosfera/db';
import {
  AUTH_COOKIE,
  ChannelsResponseSchema,
  KnowledgeSourceSchema,
  MeResponseSchema,
  PresignUploadResponseSchema,
} from '@stratosfera/shared';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { buildPaddedPdf } from '../src/__tests__/helpers/pdf-fixture';
import { sheetXml, xlsxEntries } from '../src/__tests__/helpers/xlsx-fixture';
import { buildZip } from '../src/__tests__/helpers/zip-fixture';
import { resolveMetaWebhookSecrets, signMetaPayload } from '../src/modules/meta/meta-signature';

const run = promisify(execFile);
const MB = 1024 * 1024;
const PASSWORD = 'LoadTest123!';

const loopback = z
  .url()
  .refine((url) => ['127.0.0.1', 'localhost'].includes(new URL(url).hostname), 'must be loopback');
const EnvSchema = z.object({
  SOAK_MINUTES: z.coerce.number().min(4).max(1_440).default(120),
  LOADTEST_URL: loopback.default('http://127.0.0.1:4180'),
  LOADTEST_REDIS_URL: loopback.default('redis://127.0.0.1:56380/1'),
  LOADTEST_DB_URL: loopback.default(
    'postgresql://stratosfera_migrator:loadtest@127.0.0.1:55433/stratosfera',
  ),
  /** Host folder mounted as the containers' local object storage. */
  LOADTEST_STORAGE: z.string().min(1),
  LOADTEST_PROJECT: z.string().min(1).default('stratosfera-loadtest'),
  JWT_ACCESS_SECRET: z.string().min(32).default('loadtest-only-access-secret-0123456789abcdef'),
});
const env = EnvSchema.parse(process.env);
const redis = new Redis(env.LOADTEST_REDIS_URL, { maxRetriesPerRequest: null });
const db = new PrismaClient({ datasources: { db: { url: env.LOADTEST_DB_URL } }, log: [] });
const metaSecret = resolveMetaWebhookSecrets({
  JWT_ACCESS_SECRET: env.JWT_ACCESS_SECRET,
}).appSecret;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

let failures = 0;
function check(name: string, pass: boolean, detail: string): void {
  if (!pass) failures += 1;
  say(`  [${pass ? 'PASS' : 'FAIL'}] ${name}: ${detail}`);
}

const percentile = (values: readonly number[], p: number): number =>
  [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil((p / 100) * values.length) - 1)] ?? 0;
const average = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
const mb = (bytes: number): string => `${(bytes / MB).toFixed(0)} MB`;

// ---- Containers and memory --------------------------------------------------

const SERVICES = ['api', 'worker', 'redis', 'caddy'] as const;
type Service = (typeof SERVICES)[number];

const InspectSchema = z
  .array(
    z.object({
      Id: z.string(),
      RestartCount: z.number(),
      State: z.object({
        Running: z.boolean(),
        OOMKilled: z.boolean(),
        ExitCode: z.number(),
        StartedAt: z.string(),
      }),
      HostConfig: z.object({ Memory: z.number() }),
    }),
  )
  .length(1);

const containerName = (service: string): string => `${env.LOADTEST_PROJECT}-${service}-1`;

async function inspect(service: Service) {
  const { stdout } = await run('docker', ['inspect', containerName(service)]);
  const [state] = InspectSchema.parse(JSON.parse(stdout));
  if (state === undefined) throw new Error(`no container for ${service}`);
  return state;
}

interface Usage {
  at: number;
  /** Highest use within that second, without file cache (the kernel can drop that). */
  used: number;
  /** cgroup `memory.peak`, file cache included. */
  peak: number;
  /** cgroup `memory.events` counters. */
  oomKills: number;
  ooms: number;
}

/** Reads the log of scripts/memory-monitor.ts, which describes the line format. */
async function usageSince(since: Date): Promise<Map<Service, Usage[]>> {
  const { stdout } = await run(
    'docker',
    ['logs', '--since', since.toISOString(), containerName('monitor')],
    { maxBuffer: 512 * MB },
  );
  const byId = new Map<string, Usage[]>();
  for (const line of stdout.split('\n')) {
    const [at, id, used, peak, oomKills, ooms] = line.split(' ');
    if (id === undefined || ooms === undefined) continue;
    const list = byId.get(id) ?? [];
    list.push({
      at: Number(at),
      used: Number(used),
      peak: Number(peak),
      oomKills: Number(oomKills),
      ooms: Number(ooms),
    });
    byId.set(id, list);
  }
  const usage = new Map<Service, Usage[]>();
  for (const service of SERVICES) usage.set(service, byId.get((await inspect(service)).Id) ?? []);
  return usage;
}

async function reportMemory(started: Date, before: Map<Service, string>, skipLimit?: Service) {
  const usage = await usageSince(started);
  const combined = new Map<number, number>();
  for (const service of SERVICES) {
    const samples = usage.get(service) ?? [];
    const state = await inspect(service);
    const limit = state.HostConfig.Memory;
    const used = Math.max(0, ...samples.map((s) => s.used));
    const peak = Math.max(0, ...samples.map((s) => s.peak));
    for (const s of samples) combined.set(s.at, (combined.get(s.at) ?? 0) + s.used);
    say(`  ${service}: ${mb(used)} of ${mb(limit)}, with file cache ${mb(peak)}`);
    const kills = Math.max(...samples.map((s) => s.oomKills));
    const ooms = Math.max(...samples.map((s) => s.ooms));
    check(
      `${service} hit no memory limit`,
      kills === 0 && ooms === 0,
      `oom=${String(ooms)} oom_kill=${String(kills)}`,
    );
    if (service !== skipLimit) {
      check(
        `${service} <= 85% of its limit`,
        samples.length > 0 && used <= limit * 0.85,
        `${((used / limit) * 100).toFixed(0)}% (${String(samples.length)} s)`,
      );
    }
    check(
      `${service} main process never died`,
      state.State.Running &&
        state.RestartCount === 0 &&
        !(state.State.OOMKilled && state.State.StartedAt !== before.get(service)) &&
        state.State.StartedAt === before.get(service),
      `restarts=${String(state.RestartCount)}`,
    );
  }
  const worst = Math.max(0, ...combined.values());
  check('all four together <= 1,500 MB', worst <= 1_500 * MB, mb(worst));
  return usage;
}

async function startTimes(): Promise<Map<Service, string>> {
  const times = new Map<Service, string>();
  for (const service of SERVICES) times.set(service, (await inspect(service)).State.StartedAt);
  return times;
}

async function logsOf(service: Service, since: Date): Promise<string> {
  const { stdout, stderr } = await run(
    'docker',
    ['logs', '--since', since.toISOString(), containerName(service)],
    { maxBuffer: 512 * MB },
  );
  return stdout + stderr;
}

async function checkLogs(since: Date): Promise<void> {
  const text = (await logsOf('api', since)) + (await logsOf('worker', since));
  const timeouts = text.split('P2024').length - 1;
  check('no database pool timeout (P2024)', timeouts === 0, String(timeouts));
}

// ---- HTTP -------------------------------------------------------------------

interface Reply {
  status: number;
  ms: number;
  body: unknown;
  headers: Headers | null;
}

async function http(
  method: string,
  url: string,
  options: {
    cookie?: string;
    json?: unknown;
    body?: string | FormData | Uint8Array<ArrayBuffer>;
    headers?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  if (options.json !== undefined) headers['content-type'] = 'application/json';
  const body = options.json === undefined ? options.body : JSON.stringify(options.json);
  const started = performance.now();
  try {
    const res = await fetch(new URL(url, env.LOADTEST_URL), {
      method,
      headers,
      ...(body !== undefined && { body }),
    });
    const text = await res.text();
    const isJson = res.headers.get('content-type')?.includes('json') === true;
    const parsed: unknown = isJson ? JSON.parse(text) : text;
    return {
      status: res.status,
      ms: performance.now() - started,
      body: parsed,
      headers: res.headers,
    };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : 'unknown';
    return { status: 0, ms: performance.now() - started, body: reason, headers: null };
  }
}

function ok(reply: Reply, what: string): unknown {
  if (reply.status >= 200 && reply.status < 300) return reply.body;
  throw new Error(`${what}: HTTP ${String(reply.status)} ${JSON.stringify(reply.body)}`);
}

interface Tenant {
  id: string;
  email: string;
  cookie: string;
  phoneNumberId: string;
}

function accessCookie(reply: Reply): string {
  const cookie = reply.headers?.getSetCookie().find((c) => c.startsWith(`${AUTH_COOKIE.ACCESS}=`));
  if (cookie === undefined) throw new Error('no access cookie');
  return cookie.split(';')[0] ?? '';
}

/** Every virtual user shares one IP here, unlike in production. */
async function clearRateLimits(): Promise<void> {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.unlink(...keys);
}

async function createTenants(count: number): Promise<Tenant[]> {
  const tenants: Tenant[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i % 15 === 0) await clearRateLimits();
    const email = `load-${randomUUID()}@stratosfera.test`;
    const reg = await http('POST', '/api/v1/auth/register', {
      json: { workspaceName: 'Load test', fullName: 'Load Owner', email, password: PASSWORD },
    });
    const me = MeResponseSchema.parse(ok(reg, 'register'));
    const cookie = accessCookie(reg);
    const connect = { method: 'mock', coexistence: false };
    ok(
      await http('POST', '/api/v1/channels/meta/whatsapp/connect', { cookie, json: connect }),
      'connect',
    );
    const channels = ChannelsResponseSchema.parse(
      ok(await http('GET', '/api/v1/channels', { cookie }), 'channels'),
    );
    const phoneNumberId = channels.items.find((c) => c.type === 'WHATSAPP')?.externalAccountId;
    if (phoneNumberId === undefined || phoneNumberId === null) throw new Error('no channel');
    ok(
      await http('PATCH', '/api/v1/ai-config', {
        cookie,
        json: { messageDebounceSeconds: 5, is24x7: true, visionEnabled: true },
      }),
      'ai-config',
    );
    // The trial's AI quota is too small for these volumes.
    await db.subscription.updateMany({
      where: { tenantId: me.tenant.id },
      data: {
        plan: 'BUSINESS_VIP',
        status: 'ACTIVE',
        trialEndsAt: null,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      },
    });
    tenants.push({ id: me.tenant.id, email, cookie, phoneNumberId });
  }
  await clearRateLimits();
  return tenants;
}

function pick<T>(list: readonly T[], index: number): T {
  const item = list[index % list.length];
  if (item === undefined) throw new Error('empty list');
  return item;
}

type Content = { type: 'text'; text: { body: string } } | { type: 'audio'; audio: { id: string } };

function webhook(tenant: Tenant, waId: string, content: Content): Promise<Reply> {
  const raw = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'load-waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550000000',
                phone_number_id: tenant.phoneNumberId,
              },
              contacts: [{ profile: { name: 'Load' }, wa_id: waId }],
              messages: [
                {
                  from: waId,
                  id: `wamid.load-${randomUUID()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  ...content,
                },
              ],
            },
          },
        ],
      },
    ],
  });
  return http('POST', '/api/v1/webhooks/meta', {
    body: raw,
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': signMetaPayload(raw, metaSecret),
    },
  });
}

const text = (body: string): Content => ({ type: 'text', text: { body } });
let customer = Math.floor(Math.random() * 1_000_000) * 1_000;
const newCustomer = (): string => `1555${String((customer += 1)).padStart(10, '0')}`;

// ---- Files ------------------------------------------------------------------

/** About 1.9 million characters: just under the parser's own limit. */
const largePdf = () =>
  buildPaddedPdf({
    lines: Array.from({ length: 12 }, (_, i) => `Line ${String(i)} ${'opening hours '.repeat(5)}`),
    paddingMb: 0,
    pages: 1_900,
  });
/** 1 MB on disk, 1 GB once inflated. */
const hostilePdf = () => buildPaddedPdf({ lines: ['hi'], paddingMb: 1_024, pages: 1 });
/** Few cells, but the parser would build a grid of 300 million. */
function hostileXlsx(): Buffer {
  const rows = Array.from({ length: 20_000 }, (_, i) => `<row r="${String(i + 1)}"/>`).join('');
  const last = '<row r="20001"><c r="XFD20001"><v>1</v></c></row>';
  return buildZip(xlsxEntries(sheetXml(rows + last)));
}

async function uploadPdf(tenant: Tenant, bytes: Buffer): Promise<string> {
  const contentType = 'application/pdf';
  const presigned = PresignUploadResponseSchema.parse(
    ok(
      await http('POST', '/api/v1/knowledge/sources/presign', {
        cookie: tenant.cookie,
        json: { title: 'Load', fileName: 'load.pdf', contentType, sizeBytes: bytes.byteLength },
      }),
      'presign',
    ),
  );
  const { source, upload } = presigned;
  const body = new Uint8Array(bytes);
  ok(await http('PUT', upload.url, { headers: upload.headers, body }), 'upload');
  const confirm = `/api/v1/knowledge/sources/${source.id}/confirm-upload`;
  ok(await http('POST', confirm, { cookie: tenant.cookie }), 'confirm');
  return source.id;
}

async function indexed(tenant: Tenant, sourceId: string, timeoutMs = 120_000): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const reply = await http('GET', `/api/v1/knowledge/sources/${sourceId}`, {
      cookie: tenant.cookie,
    });
    const source = KnowledgeSourceSchema.loose().safeParse(reply.body);
    if (source.success && ['READY', 'FAILED'].includes(source.data.status)) {
      return source.data.status;
    }
    await sleep(500);
  }
  return 'TIMEOUT';
}

function importXlsx(tenant: Tenant, bytes: Buffer): Promise<Reply> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)]), 'prices.xlsx');
  return http('POST', '/api/v1/services/import', { cookie: tenant.cookie, body: form });
}

// ---- Load building blocks -----------------------------------------------------

const READS = ['/dashboard/summary', '/inbox/conversations', '/bookings', '/billing'];

/** `users` readers with a pause between requests, until `until`. */
async function readers(tenants: readonly Tenant[], users: number, pauseMs: number, until: number) {
  const replies: { status: number; ms: number }[] = [];
  await Promise.all(
    Array.from({ length: users }, async (_, user) => {
      for (let i = user; performance.now() < until; i += 1) {
        const { cookie } = pick(tenants, user);
        const { status, ms } = await http('GET', `/api/v1${pick(READS, i)}`, { cookie });
        replies.push({ status, ms });
        await sleep(pauseMs);
      }
    }),
  );
  return replies;
}

async function every(ms: number, until: number, task: (i: number) => Promise<void>): Promise<void> {
  const tasks: Promise<void>[] = [];
  for (let i = 0; performance.now() < until; i += 1) {
    tasks.push(task(i));
    await sleep(Math.min(ms, Math.max(0, until - performance.now())));
  }
  await Promise.all(tasks);
}

interface Stream {
  status: number;
  closed: Promise<void>;
  isOpen: () => boolean;
  abort: () => void;
}

async function openStream(tenant: Tenant): Promise<Stream> {
  const controller = new AbortController();
  const res = await fetch(new URL('/api/v1/inbox/stream', env.LOADTEST_URL), {
    headers: { cookie: tenant.cookie, accept: 'text/event-stream' },
    signal: controller.signal,
  });
  let open = res.status === 200;
  const drain = async (): Promise<void> => {
    try {
      await res.body?.pipeTo(new WritableStream());
    } catch (err: unknown) {
      // Aborted by us or cut by the server: both simply end the stream.
      if (!(err instanceof Error)) throw err;
    } finally {
      open = false;
    }
  };
  return {
    status: res.status,
    closed: drain(),
    isOpen: () => open,
    abort: () => {
      controller.abort();
    },
  };
}

const statusCounts = (replies: readonly { status: number }[]): string => {
  const counts = new Map<number, number>();
  for (const { status } of replies) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, n]) => `${String(status)}x${String(n)}`).join(' ');
};

const CountSchema = z.array(z.object({ n: z.number() })).length(1);
async function messageCount(tenants: readonly Tenant[], sender: 'CUSTOMER' | 'AI') {
  const ids = tenants.map((t) => t.id);
  const rows: unknown = await db.$queryRaw`
    SELECT count(*)::int AS n FROM messages
     WHERE tenant_id = ANY(${ids}::uuid[]) AND sender_type::text = ${sender}`;
  return CountSchema.parse(rows)[0]?.n ?? 0;
}

async function waitFor(what: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await what()) return true;
    await sleep(500);
  }
  return false;
}

// ---- Scenarios ----------------------------------------------------------------

async function s2(started: Date, before: Map<Service, string>): Promise<void> {
  const tenants = await createTenants(40);
  const streams = await Promise.all(
    tenants.flatMap((t) => Array.from({ length: 5 }, () => openStream(t))),
  );
  check(
    '200 live streams open',
    streams.every((s) => s.status === 200),
    statusCounts(streams),
  );
  const [pdf, xlsx] = [await hostilePdf(), hostileXlsx()];
  const until = performance.now() + 60_000;
  const health: number[] = [];
  const imports: Reply[] = [];
  const hooks: Reply[] = [];
  const sources: { tenant: Tenant; id: string }[] = [];
  const [reads] = await Promise.all([
    readers(tenants, 30, 100, until),
    every(500, until, async () => {
      health.push((await http('GET', '/health/live')).status);
    }),
    every(200, until, async () => {
      hooks.push(await webhook(pick(tenants, hooks.length), newCustomer(), text('Hello!')));
    }),
    every(3_000, until, async (i) => {
      imports.push(await importXlsx(pick(tenants, i), xlsx));
    }),
    every(5_000, until, async (i) => {
      const tenant = pick(tenants, i);
      sources.push({ tenant, id: await uploadPdf(tenant, pdf) });
    }),
  ]);
  const p95 = percentile(
    reads.map((r) => r.ms),
    95,
  );
  check(
    '/health/live never failed',
    health.every((s) => s === 200),
    `${String(health.length)} checks`,
  );
  check('API p95 < 500 ms', p95 < 500, `${p95.toFixed(0)} ms, ${statusCounts(reads)}`);
  check(
    'reads all 200',
    reads.every((r) => r.status === 200),
    statusCounts(reads),
  );
  check(
    'webhooks all 200',
    hooks.every((r) => r.status === 200),
    statusCounts(hooks),
  );
  check(
    'hostile spreadsheets refused cleanly',
    imports.every((r) => [400, 413, 422, 503].includes(r.status)),
    statusCounts(imports),
  );
  const outcomes = await Promise.all(sources.map((s) => indexed(s.tenant, s.id, 300_000)));
  check(
    'hostile PDFs end as FAILED',
    outcomes.every((s) => s === 'FAILED'),
    outcomes.join(' '),
  );
  const open = streams.filter((s) => s.isOpen()).length;
  check('all streams survived', open === streams.length, `${String(open)} open`);
  for (const s of streams) s.abort();
  await reportMemory(started, before);
}

const MediaRowSchema = z.array(z.object({ key: z.string() }));

async function s3(started: Date, before: Map<Service, string>): Promise<void> {
  const tenants = await createTenants(5);
  const pdf = await largePdf();
  const voice = Buffer.alloc(12 * MB, 7);
  const statuses: string[] = [];
  for (let round = 1; round <= 3; round += 1) {
    // Several files, so a parse is running whenever the replies hold their media.
    const files = await Promise.all(
      tenants.map(async (tenant) => ({ tenant, id: await uploadPdf(tenant, pdf) })),
    );
    const from = newCustomer();
    // The API stamps the messages, and its clock may run slightly behind ours.
    const since = new Date(Date.now() - 1_000);
    for (const tenant of tenants) {
      ok(await webhook(tenant, from, { type: 'audio', audio: { id: 'mock-media-audio' } }), 'hook');
    }
    let keys: string[] = [];
    await waitFor(async () => {
      const rows: unknown = await db.$queryRaw`
        SELECT media_storage_key AS key FROM messages
         WHERE tenant_id = ANY(${tenants.map((t) => t.id)}::uuid[]) AND created_at >= ${since}
           AND sender_type::text = 'CUSTOMER' AND media_storage_key IS NOT NULL`;
      keys = MediaRowSchema.parse(rows).map((r) => r.key);
      return keys.length === tenants.length;
    }, 4_000);
    if (keys.length !== tenants.length) throw new Error('voice notes were not stored in time');
    // The mock channel delivers a tiny file: swap it before the 5 s debounce ends.
    await Promise.all(keys.map((key) => writeFile(path.join(env.LOADTEST_STORAGE, key), voice)));
    const answered = await waitFor(
      async () => (await messageCount(tenants, 'AI')) >= round * tenants.length,
      90_000,
    );
    check(`round ${String(round)}: 5 voice notes answered`, answered, String(answered));
    statuses.push(...(await Promise.all(files.map((f) => indexed(f.tenant, f.id)))));
  }
  check(
    'every large file indexed',
    statuses.every((s) => s === 'READY'),
    statuses.join(' '),
  );
  await reportMemory(started, before);
}

async function s4(started: Date, before: Map<Service, string>): Promise<void> {
  const tenants = await createTenants(5);
  const ids = await Promise.all(
    tenants.map(async (tenant) => {
      const created = await http('POST', '/api/v1/sandbox/conversations', {
        cookie: tenant.cookie,
        json: {},
      });
      return z.object({ id: z.string() }).loose().parse(ok(created, 'sandbox')).id;
    }),
  );
  // A WAV header, so the type check accepts it.
  const audio = Buffer.alloc(10 * MB - 1_024, 1);
  audio.write('RIFF', 0, 'latin1');
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8, 'latin1');
  const replies: Reply[] = [];
  const xlsx = hostileXlsx();
  for (let round = 0; round < 4; round += 1) {
    const parse = importXlsx(pick(tenants, round), xlsx);
    const uploads = tenants.map((tenant, i) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'note.wav');
      const url = `/api/v1/sandbox/conversations/${pick(ids, i)}/media`;
      return http('POST', url, { cookie: tenant.cookie, body: form });
    });
    replies.push(...(await Promise.all(uploads)));
    await parse;
  }
  check(
    'uploads: only 2xx or 503',
    replies.every((r) => (r.status >= 200 && r.status < 300) || r.status === 503),
    statusCounts(replies),
  );
  await reportMemory(started, before);
}

async function redisUsage(): Promise<number> {
  const info = await redis.info('memory');
  const used = Number(/^used_memory:(\d+)/mu.exec(info)?.[1]);
  const max = Number(/^maxmemory:(\d+)/mu.exec(info)?.[1]);
  return used / max;
}

async function s5(started: Date, before: Map<Service, string>): Promise<void> {
  const tenants = await createTenants(5);
  const filler: string[] = [];
  const fill = async (ratio: number): Promise<void> => {
    while ((await redisUsage()) < ratio) {
      const key = `loadtest:filler:${String(filler.length)}`;
      // Random, so neither the AOF nor the rewrite can compress it.
      const value = Buffer.concat(
        Array.from({ length: 6_400 }, () => randomUUID()).map((id) => Buffer.from(id)),
      );
      await redis.set(key, value, 'EX', 3_600);
      filler.push(key);
    }
  };
  await fill(0.75);
  const alerted = await waitFor(
    async () => (await logsOf('worker', started)).includes('redis_memory_high'),
    75_000,
  );
  check('alert at 70%', alerted, String(alerted));
  await fill(0.97);
  try {
    for (let i = 0; i < 200; i += 1) {
      await redis.set(`loadtest:last:${String(i)}`, Buffer.alloc(100_000, 1), 'EX', 3_600);
      filler.push(`loadtest:last:${String(i)}`);
    }
  } catch (err: unknown) {
    if (!(err instanceof Error && err.message.startsWith('OOM'))) throw err;
  }
  const refused = await webhook(pick(tenants, 0), newCustomer(), text('Hello!'));
  check(
    'full Redis: webhook gets an error, so Meta retries',
    refused.status >= 500,
    `HTTP ${String(refused.status)} ${JSON.stringify(refused.body)}`,
  );
  await redis.bgrewriteaof();
  const rewritten = await waitFor(async () => {
    const info = await redis.info('persistence');
    return (
      info.includes('aof_rewrite_in_progress:0') && info.includes('aof_last_bgrewrite_status:ok')
    );
  }, 60_000);
  check('AOF rewrite at the limit succeeds', rewritten, String(rewritten));
  await redis.unlink(...filler);

  const senders = Array.from({ length: 1_000 }, newCustomer);
  const jobs = Array.from({ length: 10_000 }, (_, i) => i);
  const replies: Reply[] = [];
  let busiest = 0;
  const watcher = setInterval(() => {
    redisUsage().then(
      (ratio) => (busiest = Math.max(busiest, ratio)),
      (err: unknown) => {
        say(`  redis check failed: ${err instanceof Error ? err.message : 'unknown'}`);
      },
    );
  }, 500);
  await Promise.all(
    Array.from({ length: 50 }, async () => {
      for (let i = jobs.pop(); i !== undefined; i = jobs.pop()) {
        const sender = i % senders.length;
        replies.push(await webhook(pick(tenants, sender), pick(senders, sender), text('Hello!')));
      }
    }),
  );
  const accepted = replies.filter((r) => r.status === 200).length;
  check('10,000 webhooks accepted', accepted === 10_000, statusCounts(replies));
  const stored = await waitFor(
    async () => (await messageCount(tenants, 'CUSTOMER')) >= accepted,
    600_000,
  );
  const count = await messageCount(tenants, 'CUSTOMER');
  check('no job lost, none doubled', stored && count === accepted, `${String(count)} messages`);
  const answered = await waitFor(
    async () => (await messageCount(tenants, 'AI')) >= senders.length,
    600_000,
  );
  check('every conversation answered', answered, String(await messageCount(tenants, 'AI')));
  clearInterval(watcher);
  check('normal use < 60%', busiest < 0.6, `${(busiest * 100).toFixed(0)}%`);
  await reportMemory(started, before, 'redis');
}

/** Sends SIGTERM like a deploy does; Docker's own kill comes only after 45 s. */
async function stop(service: Service): Promise<{ seconds: number; exitCode: number }> {
  const at = performance.now();
  await run('docker', ['stop', '-t', '45', containerName(service)]);
  const seconds = (performance.now() - at) / 1_000;
  return { seconds, exitCode: (await inspect(service)).State.ExitCode };
}

async function s6(started: Date, before: Map<Service, string>): Promise<void> {
  const tenants = await createTenants(10);
  const streams = await Promise.all(
    tenants.flatMap((t) => Array.from({ length: 5 }, () => openStream(t))),
  );
  check(
    '50 live streams open',
    streams.every((s) => s.status === 200),
    statusCounts(streams),
  );
  const until = performance.now() + 45_000;
  const hooks: Reply[] = [];
  const load = Promise.all([
    readers(tenants, 20, 50, until),
    every(200, until - 5_000, async (i) => {
      hooks.push(await webhook(pick(tenants, i), newCustomer(), text('Hello!')));
    }),
  ]);
  await sleep(5_000);
  const api = await stop('api');
  check('API exits in < 2 s', api.seconds < 2, `${api.seconds.toFixed(2)} s`);
  check('API exit code 0', api.exitCode === 0, String(api.exitCode));
  const cut = await waitFor(() => Promise.resolve(streams.every((s) => !s.isOpen())), 2_000);
  check('all streams were closed', cut, String(cut));
  await run('docker', ['start', containerName('api')]);
  await sleep(10_000);
  const worker = await stop('worker');
  check('worker exits in < 30 s', worker.seconds < 30, `${worker.seconds.toFixed(2)} s`);
  check('worker exit code 0', worker.exitCode === 0, String(worker.exitCode));
  await sleep(3_000);
  await run('docker', ['start', containerName('worker')]);
  const [reads] = await load;
  say(`  reads during the API swap: ${statusCounts(reads)}`);
  check(
    'webhooks survive the API swap (Caddy waits for the new container)',
    hooks.every((r) => r.status === 200),
    statusCounts(hooks),
  );
  const accepted = hooks.filter((r) => r.status === 200).length;
  const answered = await waitFor(
    async () => (await messageCount(tenants, 'AI')) >= accepted,
    180_000,
  );
  const [stored, replies] = [
    await messageCount(tenants, 'CUSTOMER'),
    await messageCount(tenants, 'AI'),
  ];
  check(
    'every accepted message stored and answered once',
    answered && stored >= accepted && replies === stored,
    `accepted=${String(accepted)} stored=${String(stored)} answered=${String(replies)}`,
  );
  // We restarted these two ourselves.
  const after = await startTimes();
  const expected = new Map(before);
  for (const service of ['api', 'worker'] as const) {
    expected.set(service, after.get(service) ?? '');
  }
  await reportMemory(started, expected);
}

async function soak(started: Date, before: Map<Service, string>): Promise<void> {
  const tenants = await createTenants(6);
  const pdf = await largePdf();
  const durationMs = env.SOAK_MINUTES * 60_000;
  const until = performance.now() + durationMs;
  const from = Date.now() / 1_000;
  const files: string[] = [];
  const hooks: Reply[] = [];
  let streams: Stream[] = [];
  const reopen = async (): Promise<void> => {
    for (const s of streams) s.abort();
    streams = await Promise.all(
      tenants.flatMap((t) => Array.from({ length: 4 }, () => openStream(t))),
    );
  };
  await reopen();
  const [reads] = await Promise.all([
    readers(tenants, 10, 250, until),
    every(1_000, until, async (i) => {
      hooks.push(await webhook(pick(tenants, i), newCustomer(), text('Hello!')));
    }),
    every(60_000, until, async (i) => {
      const tenant = pick(tenants, i);
      files.push(await indexed(tenant, await uploadPdf(tenant, pdf)));
    }),
    // Access tokens live for 15 minutes.
    every(10 * 60_000, until, async (i) => {
      if (i === 0) return;
      await clearRateLimits();
      for (const tenant of tenants) {
        const login = { email: tenant.email, password: PASSWORD };
        const reply = await http('POST', '/api/v1/auth/login', { json: login });
        ok(reply, 'login');
        tenant.cookie = accessCookie(reply);
      }
      await reopen();
    }),
  ]);
  for (const s of streams) s.abort();
  check(
    'reads all 200',
    reads.every((r) => r.status === 200),
    statusCounts(reads),
  );
  check(
    'webhooks all 200',
    hooks.every((r) => r.status === 200),
    statusCounts(hooks),
  );
  check(
    'every file indexed',
    files.every((s) => s === 'READY'),
    `${String(files.length)} files`,
  );
  const usage = await reportMemory(started, before);
  for (const service of SERVICES) {
    const samples = usage.get(service) ?? [];
    // With 2 h: minutes 30-60 against the last 30.
    const quarter = (n: number): number =>
      average(
        samples
          .filter((s) => {
            const progress = ((s.at - from) * 1_000) / durationMs;
            return progress >= n / 4 && progress < (n + 1) / 4;
          })
          .map((s) => s.used),
      );
    const growth = quarter(3) / quarter(1) - 1;
    check(
      `${service} memory is flat (last quarter vs second, <= +10%)`,
      growth <= 0.1,
      `${[0, 1, 2, 3].map((n) => mb(quarter(n))).join(' -> ')} (${(growth * 100).toFixed(1)}%)`,
    );
  }
}

const SCENARIOS = { soak, s2, s3, s4, s5, s6 } as const;

async function main(): Promise<void> {
  const name = z
    .enum(['soak', 's2', 's3', 's4', 's5', 's6'])
    .default('soak')
    .parse(process.argv[2]);
  const started = new Date();
  say(`=== ${name} ===`);
  try {
    await SCENARIOS[name](started, await startTimes());
    await checkLogs(started);
  } finally {
    await db.$disconnect();
    redis.disconnect();
  }
  say(`${name}: ${failures === 0 ? 'PASS' : `FAIL (${String(failures)})`}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : 'unknown error'}\n`);
  process.exitCode = 1;
});
