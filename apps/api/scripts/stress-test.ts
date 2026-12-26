/**
 * Stratosfera stress-test runner (dev tool, never shipped: excluded from the
 * tsup bundle and from the Docker build context).
 *
 *   pnpm stress
 *
 * Drives the REAL running stack (built `api` + `worker`, Postgres, Redis) with
 * every provider in `mock` mode. The caller (launcher script) provides the
 * environment; this runner deliberately does NOT read `.env`, so paid-provider
 * keys unset by the launcher can never be re-injected.
 *
 * Required env: DATABASE_URL (imported by @stratosfera/db), DIRECT_URL (migrator
 * role: seeding, telemetry, cleanup only), JWT_ACCESS_SECRET (to derive the mock
 * Meta / Paddle webhook secrets exactly like the API), STRESS_REDIS_URL (a
 * dedicated Redis DB index >= 1, FLUSHDB'd at start).
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { PrismaClient } from '@stratosfera/db';
import {
  AI_REPLY_DEBOUNCE_QUEUE,
  AUTH_COOKIE,
  BOOKING_REMINDERS_QUEUE,
  BookingResourceSchema,
  ChannelsResponseSchema,
  ENGAGEMENT_QUEUE,
  ErrorResponseSchema,
  INBOX_STREAM_REPLACED_EVENT,
  InboxStreamEventSchema,
  KNOWLEDGE_INDEXING_QUEUE,
  META_INBOUND_QUEUE,
  MeResponseSchema,
  OUTBOUND_WEBHOOKS_QUEUE,
  ServiceSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import {
  resolvePaddleWebhookSecret,
  signPaddlePayload,
} from '../src/modules/billing/paddle-signature';
import { resolveMetaWebhookSecrets, signMetaPayload } from '../src/modules/meta/meta-signature';

const execFileAsync = promisify(execFile);

/** CLI output (this is a dev tool's report, not backend logging). */
function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

function sayErr(text: string): void {
  process.stderr.write(`${text}\n`);
}

// ---------------------------------------------------------------------------
// Configuration (boundary validation + safety guards)
// ---------------------------------------------------------------------------

const emptyAsUndefined = (v: unknown): unknown => (v === '' ? undefined : v);
const optionalString = z.preprocess(emptyAsUndefined, z.string().min(1).optional());
const optionalPid = z.preprocess(emptyAsUndefined, z.coerce.number().int().positive().optional());

const StressEnvSchema = z.object({
  NODE_ENV: optionalString,
  JWT_ACCESS_SECRET: z.string().min(32),
  DIRECT_URL: z.string().min(1),
  STRESS_REDIS_URL: z.string().min(1),
  STRESS_API_URL: z.preprocess(emptyAsUndefined, z.url().default('http://127.0.0.1:4100')),
  STRESS_BULLMQ_PREFIX: z.preprocess(emptyAsUndefined, z.string().min(1).default('stress')),
  STRESS_MIXED_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce.number().int().min(5).max(600).default(30),
  ),
  STRESS_API_LOG: optionalString,
  STRESS_WORKER_LOG: optionalString,
  STRESS_API_PID: optionalPid,
  STRESS_WORKER_PID: optionalPid,
  // Paid-provider keys: must be absent (the launcher unsets them).
  OPENAI_API_KEY: optionalString,
  META_APP_ID: optionalString,
  META_APP_SECRET: optionalString,
  PADDLE_API_KEY: optionalString,
  PADDLE_WEBHOOK_SECRET: optionalString,
  RESEND_API_KEY: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
});
type StressEnv = z.infer<typeof StressEnvSchema>;

const PAID_KEYS = [
  'OPENAI_API_KEY',
  'META_APP_ID',
  'META_APP_SECRET',
  'PADDLE_API_KEY',
  'PADDLE_WEBHOOK_SECRET',
  'RESEND_API_KEY',
  'GOOGLE_CLIENT_SECRET',
] as const;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function loadStressEnv(): StressEnv {
  const parsed = StressEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid stress env (fields: ${fields})`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === 'production') throw new Error('Refusing to run with NODE_ENV=production');
  const present = PAID_KEYS.filter((k) => env[k] !== undefined);
  if (present.length > 0) {
    throw new Error(`Refusing to run: paid-provider keys are set (${present.join(', ')})`);
  }
  if (!LOOPBACK_HOSTS.has(new URL(env.STRESS_API_URL).hostname)) {
    throw new Error('Refusing to run: STRESS_API_URL must be a loopback address');
  }
  if (redisDbIndex(env.STRESS_REDIS_URL) < 1) {
    throw new Error('Refusing to run: STRESS_REDIS_URL must select a dedicated DB index >= 1');
  }
  return env;
}

function redisDbIndex(url: string): number {
  const path = new URL(url).pathname.replace(/^\//u, '');
  if (path === '') return 0;
  const index = Number(path);
  return Number.isInteger(index) ? index : 0;
}

// ---------------------------------------------------------------------------
// Measurement helpers
// ---------------------------------------------------------------------------

interface Sample {
  label: string;
  status: number;
  ms: number;
  errorCode: string | null;
}

interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

interface ScenarioResult {
  name: string;
  samples: Sample[];
  checks: Check[];
  notes: string[];
}

function newScenario(name: string): ScenarioResult {
  return { name, samples: [], checks: [], notes: [] };
}

function check(result: ScenarioResult, name: string, pass: boolean, detail: string): void {
  result.checks.push({ name, pass, detail });
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? 0;
}

function histogram(samples: readonly Sample[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const s of samples) counts.set(s.status, (counts.get(s.status) ?? 0) + 1);
  return new Map([...counts.entries()].sort((a, b) => a[0] - b[0]));
}

function countStatus(samples: readonly Sample[], predicate: (status: number) => boolean): number {
  return samples.filter((s) => predicate(s.status)).length;
}

const is5xx = (status: number): boolean => status >= 500 || status === 0;

function fmtMs(ms: number): string {
  return `${ms.toFixed(1)}ms`;
}

function fmtHistogram(samples: readonly Sample[]): string {
  return [...histogram(samples).entries()]
    .map(([status, n]) => `${status === 0 ? 'ERR' : String(status)}x${String(n)}`)
    .join(' ');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

interface HttpResult {
  sample: Sample;
  body: unknown;
  headers: Headers | null;
}

function parseJson(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return text;
    throw err;
  }
}

function makeHttp(baseUrl: string) {
  return async function http(
    label: string,
    path: string,
    init: {
      method?: string;
      cookie?: string;
      json?: unknown;
      raw?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<HttpResult> {
    const headers: Record<string, string> = { ...init.headers };
    if (init.cookie !== undefined) headers.cookie = init.cookie;
    let body: string | undefined;
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    } else if (init.raw !== undefined) {
      headers['content-type'] = 'application/json';
      body = init.raw;
    }
    const started = performance.now();
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(body !== undefined && { body }),
      });
      const parsed = parseJson(await res.text());
      const ms = performance.now() - started;
      const envelope = ErrorResponseSchema.safeParse(parsed);
      return {
        sample: {
          label,
          status: res.status,
          ms,
          errorCode: envelope.success ? envelope.data.error.code : null,
        },
        body: parsed,
        headers: res.headers,
      };
    } catch (err: unknown) {
      const ms = performance.now() - started;
      const message = err instanceof Error ? err.message : 'unknown network error';
      return {
        sample: { label, status: 0, ms, errorCode: `NETWORK:${message}` },
        body: null,
        headers: null,
      };
    }
  };
}
type Http = ReturnType<typeof makeHttp>;

function expectOk(result: HttpResult, what: string): unknown {
  if (result.sample.status < 200 || result.sample.status >= 300) {
    const code = result.sample.errorCode ?? 'no error envelope';
    throw new Error(`${what} failed: HTTP ${String(result.sample.status)} (${code})`);
  }
  return result.body;
}

// ---------------------------------------------------------------------------
// SSE client
// ---------------------------------------------------------------------------

interface SseEvent {
  type: string;
  conversationId: string | null;
  receivedAt: number;
}

interface SseStream {
  tenantIndex: number;
  status: number;
  events: SseEvent[];
  error: string | null;
  /** The server closed it. */
  ended: boolean;
  abort: () => void;
  finished: Promise<void>;
}

async function openSse(baseUrl: string, cookie: string, tenantIndex: number): Promise<SseStream> {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/v1/inbox/stream`, {
    headers: { cookie, accept: 'text/event-stream' },
    signal: controller.signal,
  });
  const stream: SseStream = {
    tenantIndex,
    status: res.status,
    events: [],
    error: null,
    ended: false,
    abort: () => {
      controller.abort();
    },
    finished: Promise.resolve(),
  };
  if (res.status !== 200 || res.body === null) {
    await res.text();
    return stream;
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = res.body.getReader();
  const decoder = new TextDecoder();
  stream.finished = (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          stream.ended = true;
          return;
        }
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame
            .split('\n')
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice('data: '.length))
            .join('\n');
          // The "replaced by a newer tab" notice is a named event, not an inbox event.
          const replaced = frame.startsWith(`event: ${INBOX_STREAM_REPLACED_EVENT}\n`);
          if (data !== '' && !replaced) {
            const parsed = InboxStreamEventSchema.safeParse(parseJson(data));
            if (parsed.success) {
              stream.events.push({
                type: parsed.data.type,
                conversationId: parsed.data.conversationId,
                receivedAt: performance.now(),
              });
            } else {
              stream.error = 'invalid SSE event payload';
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      stream.error = err instanceof Error ? err.message : 'unknown stream error';
    }
  })();
  return stream;
}

// ---------------------------------------------------------------------------
// Test tenants
// ---------------------------------------------------------------------------

interface StressTenant {
  index: number;
  tenantId: string;
  userId: string;
  email: string;
  cookie: string;
  phoneNumberId: string;
  serviceId: string;
  resourceId: string;
  paddleSubscriptionId: string;
  paddleCustomerId: string;
}

const STRESS_PASSWORD = 'StressPass123!';
const TENANT_COUNT = 5;

function accessCookieFrom(headers: Headers | null): string {
  const prefix = `${AUTH_COOKIE.ACCESS}=`;
  const raw = headers?.getSetCookie().find((c) => c.startsWith(prefix));
  if (raw === undefined) throw new Error('register: access cookie missing');
  return raw.split(';')[0] ?? '';
}

async function createTenant(
  http: Http,
  admin: PrismaClient,
  runId: string,
  index: number,
  registry: { tenantIds: string[]; emails: string[] },
): Promise<StressTenant> {
  const email = `stress+${runId}-${String(index)}@stratosfera.test`;
  registry.emails.push(email);
  const reg = await http('setup:register', '/api/v1/auth/register', {
    method: 'POST',
    json: {
      workspaceName: `Stress ${runId} #${String(index)}`,
      fullName: `Stress Owner ${String(index)}`,
      email,
      password: STRESS_PASSWORD,
    },
  });
  const me = MeResponseSchema.parse(expectOk(reg, 'register'));
  registry.tenantIds.push(me.tenant.id);
  const cookie = accessCookieFrom(reg.headers);

  expectOk(
    await http('setup:connect', '/api/v1/channels/meta/whatsapp/connect', {
      method: 'POST',
      cookie,
      json: { method: 'mock', coexistence: false },
    }),
    'connect whatsapp',
  );
  const channels = ChannelsResponseSchema.parse(
    expectOk(await http('setup:channels', '/api/v1/channels', { cookie }), 'list channels'),
  );
  if (channels.metaMode !== 'mock') throw new Error('API is not in META_PROVIDER=mock mode');
  const wa = channels.items.find((c) => c.type === 'WHATSAPP' && c.connected);
  if (wa === undefined || wa.externalAccountId === null)
    throw new Error('mock WhatsApp channel not connected');

  const service = ServiceSchema.parse(
    expectOk(
      await http('setup:service', '/api/v1/services', {
        method: 'POST',
        cookie,
        json: { name: 'Stress haircut', durationMinutes: 60, priceMinor: 10_000, currency: 'AMD' },
      }),
      'create service',
    ),
  );
  const resource = BookingResourceSchema.parse(
    expectOk(
      await http('setup:resource', '/api/v1/booking-resources', {
        method: 'POST',
        cookie,
        json: { name: 'Stress chair' },
      }),
      'create resource',
    ),
  );
  expectOk(
    await http('setup:ai-config', '/api/v1/ai-config', {
      method: 'PATCH',
      cookie,
      json: { messageDebounceSeconds: 5, is24x7: true },
    }),
    'update ai-config',
  );

  const paddleSubscriptionId = `sub_stress_${runId}_${String(index)}`;
  const paddleCustomerId = `ctm_stress_${runId}_${String(index)}`;
  // Test-only seed through the migrator role: ACTIVE BUSINESS_VIP + Paddle ids.
  await admin.$executeRaw`
    INSERT INTO subscriptions (id, tenant_id, plan, status, paddle_subscription_id,
      paddle_customer_id, paddle_price_id, current_period_start, current_period_end, updated_at)
    VALUES (gen_random_uuid(), ${me.tenant.id}::uuid, 'BUSINESS_VIP'::"PlanTier",
      'ACTIVE'::"SubscriptionStatus", ${paddleSubscriptionId}, ${paddleCustomerId},
      'pri_mock_business_vip', now(), now() + interval '30 days', now())
    ON CONFLICT (tenant_id) DO UPDATE SET
      plan = EXCLUDED.plan, status = EXCLUDED.status, trial_ends_at = NULL,
      paddle_subscription_id = EXCLUDED.paddle_subscription_id,
      paddle_customer_id = EXCLUDED.paddle_customer_id,
      paddle_price_id = EXCLUDED.paddle_price_id,
      current_period_start = EXCLUDED.current_period_start,
      current_period_end = EXCLUDED.current_period_end,
      last_paddle_event_at = NULL, updated_at = now()`;

  return {
    index,
    tenantId: me.tenant.id,
    userId: me.user.id,
    email,
    cookie,
    phoneNumberId: wa.externalAccountId,
    serviceId: service.id,
    resourceId: resource.id,
    paddleSubscriptionId,
    paddleCustomerId,
  };
}

// ---------------------------------------------------------------------------
// Payload builders
// ---------------------------------------------------------------------------

function waTextPayload(
  phoneNumberId: string,
  waId: string,
  name: string,
  messageId: string,
  body: string,
): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'stress-waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: phoneNumberId },
              contacts: [{ profile: { name }, wa_id: waId }],
              messages: [
                {
                  from: waId,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

type PaddleStatus = 'active' | 'past_due' | 'canceled' | 'trialing';

function paddleSubscriptionEvent(
  tenant: StressTenant,
  eventId: string,
  occurredAt: Date,
  status: PaddleStatus,
  priceId: string,
): string {
  const start = new Date(occurredAt.getTime());
  const end = new Date(occurredAt.getTime() + 30 * 24 * 3_600_000);
  return JSON.stringify({
    event_id: eventId,
    event_type: 'subscription.updated',
    occurred_at: occurredAt.toISOString(),
    data: {
      id: tenant.paddleSubscriptionId,
      status,
      customer_id: tenant.paddleCustomerId,
      items: [{ price: { id: priceId } }],
      current_billing_period: { starts_at: start.toISOString(), ends_at: end.toISOString() },
      scheduled_change: null,
      custom_data: null,
    },
  });
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

const QUEUE_NAMES = [
  META_INBOUND_QUEUE,
  AI_REPLY_DEBOUNCE_QUEUE,
  ENGAGEMENT_QUEUE,
  BOOKING_REMINDERS_QUEUE,
  OUTBOUND_WEBHOOKS_QUEUE,
  KNOWLEDGE_INDEXING_QUEUE,
] as const;

interface QueueCounts {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
}

interface Telemetry {
  label: string;
  redisUsedMemory: string;
  redisPeakMemory: string;
  redisStressDbKeys: number;
  pg: { user: string; state: string; count: number }[];
  queues: Map<string, QueueCounts>;
  apiRssMb: number | null;
  workerRssMb: number | null;
}

function infoField(info: string, field: string): string {
  const line = info.split('\r\n').find((l) => l.startsWith(`${field}:`));
  return line === undefined ? '?' : line.slice(field.length + 1);
}

async function rssMb(pid: number | undefined): Promise<number | null> {
  if (pid === undefined) return null;
  const { stdout } = await execFileAsync('ps', ['-o', 'rss=', '-p', String(pid)]);
  const kb = Number(stdout.trim());
  return Number.isFinite(kb) && kb > 0 ? kb / 1024 : null;
}

async function queueCounts(queues: Map<string, Queue>): Promise<Map<string, QueueCounts>> {
  const out = new Map<string, QueueCounts>();
  for (const [name, queue] of queues) {
    const c = await queue.getJobCounts(
      'waiting',
      'prioritized',
      'active',
      'delayed',
      'failed',
      'completed',
    );
    out.set(name, {
      waiting: (c.waiting ?? 0) + (c.prioritized ?? 0),
      active: c.active ?? 0,
      delayed: c.delayed ?? 0,
      failed: c.failed ?? 0,
      completed: c.completed ?? 0,
    });
  }
  return out;
}

const PgActivityRowSchema = z.object({ user: z.string(), state: z.string(), count: z.number() });

async function snapshot(
  label: string,
  env: StressEnv,
  redis: Redis,
  admin: PrismaClient,
  queues: Map<string, Queue>,
): Promise<Telemetry> {
  const info = await redis.info('memory');
  const pgRows: unknown = await admin.$queryRaw`
    SELECT coalesce(usename, '(system)') AS "user", coalesce(state, '(none)') AS state,
           count(*)::int AS count
    FROM pg_stat_activity
    WHERE datname = current_database()
    GROUP BY 1, 2
    ORDER BY 1, 2`;
  return {
    label,
    redisUsedMemory: infoField(info, 'used_memory_human'),
    redisPeakMemory: infoField(info, 'used_memory_peak_human'),
    redisStressDbKeys: await redis.dbsize(),
    pg: z.array(PgActivityRowSchema).parse(pgRows),
    queues: await queueCounts(queues),
    apiRssMb: await rssMb(env.STRESS_API_PID),
    workerRssMb: await rssMb(env.STRESS_WORKER_PID),
  };
}

const ERROR_LOG_PATTERN = /"level":(50|60)\b/u;
const POOL_TIMEOUT_PATTERN = /P2024|Timed out fetching a new connection/u;

async function readLog(path: string | undefined): Promise<string[] | null> {
  if (path === undefined) return null;
  const text = await readFile(path, 'utf8');
  return text.split('\n');
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

interface Ctx {
  env: StressEnv;
  http: Http;
  admin: PrismaClient;
  queues: Map<string, Queue>;
  tenants: StressTenant[];
  runId: string;
  metaSecret: string;
  paddleSecret: string;
}

function tenantAt(ctx: Ctx, index: number): StressTenant {
  const tenant = ctx.tenants[index];
  if (tenant === undefined) throw new Error(`tenant ${String(index)} missing`);
  return tenant;
}

const CountRowSchema = z.array(z.object({ n: z.number() }));

async function scenarioBookingRace(ctx: Ctx): Promise<ScenarioResult> {
  const result = newScenario('1. Booking race storm');
  const tenant = tenantAt(ctx, 0);
  const tomorrow = new Date();
  const startAt = new Date(
    Date.UTC(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth(),
      tomorrow.getUTCDate() + 1,
      12,
      0,
      0,
    ),
  );
  const attempts = 30;
  const responses = await Promise.all(
    Array.from({ length: attempts }, (_, i) =>
      ctx.http('POST /bookings', '/api/v1/bookings', {
        method: 'POST',
        cookie: tenant.cookie,
        json: {
          serviceId: tenant.serviceId,
          resourceId: tenant.resourceId,
          startAt: startAt.toISOString(),
          customerName: `Racer ${String(i)}`,
          idempotencyKey: `stress-${ctx.runId}-race-${String(i)}`,
        },
      }),
    ),
  );
  result.samples.push(...responses.map((r) => r.sample));
  const created = countStatus(result.samples, (s) => s === 201);
  const conflicts = countStatus(result.samples, (s) => s === 409);
  const errors = countStatus(result.samples, is5xx);
  check(result, 'exactly 1 x 201', created === 1, `201=${String(created)}`);
  check(result, 'exactly 29 x 409', conflicts === attempts - 1, `409=${String(conflicts)}`);
  check(result, '0 x 5xx', errors === 0, `5xx=${String(errors)}`);
  const codes = new Set(
    responses.filter((r) => r.sample.status === 409).map((r) => r.sample.errorCode ?? 'none'),
  );
  result.notes.push(`409 error codes: ${[...codes].join(', ') || '-'}`);
  const rows: unknown = await ctx.admin.$queryRaw`
    SELECT count(*)::int AS n FROM bookings
    WHERE tenant_id = ${tenant.tenantId}::uuid AND resource_id = ${tenant.resourceId}::uuid
      AND start_at = ${startAt} AND status <> 'CANCELLED'`;
  const live = CountRowSchema.parse(rows)[0]?.n ?? -1;
  check(result, 'DB: exactly 1 live booking in slot', live === 1, `rows=${String(live)}`);
  return result;
}

const BURST_TEXTS = [
  'Hello!',
  'What services do you offer?',
  'Are you open this week?',
  'Do you have parking nearby?',
  'Thank you',
];

async function waitForDrain(
  ctx: Ctx,
  aiCount: () => Promise<number>,
  timeoutMs: number,
): Promise<{
  drained: boolean;
  waitedMs: number;
}> {
  const started = performance.now();
  let lastAi = -1;
  let stableSince = performance.now();
  while (performance.now() - started < timeoutMs) {
    const counts = await queueCounts(ctx.queues);
    const busy = [META_INBOUND_QUEUE, AI_REPLY_DEBOUNCE_QUEUE].some((name) => {
      const c = counts.get(name);
      return c === undefined || c.waiting + c.active + c.delayed > 0;
    });
    const ai = await aiCount();
    if (ai !== lastAi || busy) {
      lastAi = ai;
      stableSince = performance.now();
    } else if (performance.now() - stableSince >= 3_000) {
      return { drained: true, waitedMs: performance.now() - started };
    }
    await sleep(250);
  }
  return { drained: false, waitedMs: performance.now() - started };
}

const ConversationRowSchema = z.array(
  z.object({
    conversation_id: z.string(),
    customer: z.number(),
    ai: z.number(),
    system: z.number(),
  }),
);

async function scenarioMetaStorm(
  ctx: Ctx,
  failedBefore: Map<string, QueueCounts>,
): Promise<ScenarioResult> {
  const result = newScenario('2. Meta webhook & debounce storm');
  const customersPerTenant = 6;
  const payloads: string[] = [];
  for (const tenant of ctx.tenants) {
    for (let c = 0; c < customersPerTenant; c++) {
      const waId = `1555${String(tenant.index)}${String(c).padStart(2, '0')}${ctx.runId.replace(/\D/gu, '').slice(-6).padStart(6, '0')}`;
      BURST_TEXTS.forEach((text, m) => {
        payloads.push(
          waTextPayload(
            tenant.phoneNumberId,
            waId,
            `Customer ${String(tenant.index)}-${String(c)}`,
            `wamid.stress-${ctx.runId}-${String(tenant.index)}-${String(c)}-${String(m)}`,
            text,
          ),
        );
      });
    }
  }
  const responses = await Promise.all(
    payloads.map((raw) =>
      ctx.http('POST /webhooks/meta', '/api/v1/webhooks/meta', {
        method: 'POST',
        raw,
        headers: { 'x-hub-signature-256': signMetaPayload(raw, ctx.metaSecret) },
      }),
    ),
  );
  result.samples.push(...responses.map((r) => r.sample));
  const ok = countStatus(result.samples, (s) => s === 200);
  const p95 = percentile(
    result.samples.map((s) => s.ms),
    95,
  );
  check(
    result,
    `all ${String(payloads.length)} x 200`,
    ok === payloads.length,
    `200=${String(ok)}`,
  );
  check(result, 'ingest p95 < 200ms', p95 < 200, fmtMs(p95));

  const tenantIds = ctx.tenants.map((t) => t.tenantId);
  const aiCount = async (): Promise<number> => {
    const rows: unknown = await ctx.admin.$queryRaw`
      SELECT count(*)::int AS n FROM messages
      WHERE tenant_id = ANY(${tenantIds}::uuid[]) AND sender_type = 'AI'`;
    return CountRowSchema.parse(rows)[0]?.n ?? 0;
  };
  const drain = await waitForDrain(ctx, aiCount, 90_000);
  check(result, 'queues drained (<= 90s)', drain.drained, `waited ${fmtMs(drain.waitedMs)}`);

  const totals: unknown = await ctx.admin.$queryRaw`
    SELECT count(*)::int AS n, count(DISTINCT external_message_id)::int AS d FROM messages
    WHERE tenant_id = ANY(${tenantIds}::uuid[]) AND sender_type = 'CUSTOMER'`;
  const total = z.array(z.object({ n: z.number(), d: z.number() })).parse(totals)[0];
  const convRows: unknown = await ctx.admin.$queryRaw`
    SELECT conversation_id::text AS conversation_id,
           (count(*) FILTER (WHERE sender_type = 'CUSTOMER'))::int AS customer,
           (count(*) FILTER (WHERE sender_type = 'AI'))::int AS ai,
           (count(*) FILTER (WHERE sender_type = 'SYSTEM'))::int AS system
    FROM messages WHERE tenant_id = ANY(${tenantIds}::uuid[])
    GROUP BY conversation_id`;
  const conversations = ConversationRowSchema.parse(convRows);
  const aiTotal = conversations.reduce((sum, c) => sum + c.ai, 0);
  const systemTotal = conversations.reduce((sum, c) => sum + c.system, 0);
  const badConvs = conversations.filter((c) => c.ai !== 1 || c.customer !== BURST_TEXTS.length);
  check(
    result,
    `DB: ${String(payloads.length)} customer messages, 0 duplicates`,
    total?.n === payloads.length && total.d === payloads.length,
    `rows=${String(total?.n ?? -1)} distinct=${String(total?.d ?? -1)}`,
  );
  check(
    result,
    `DB: ${String(ctx.tenants.length * customersPerTenant)} conversations x (5 in / 1 AI)`,
    conversations.length === ctx.tenants.length * customersPerTenant && badConvs.length === 0,
    `conversations=${String(conversations.length)} aiReplies=${String(aiTotal)} off=${String(badConvs.length)}`,
  );
  if (badConvs.length > 0) {
    result.notes.push(
      `off conversations (customer/ai): ${badConvs
        .slice(0, 10)
        .map((c) => `${String(c.customer)}/${String(c.ai)}`)
        .join(' ')}`,
    );
  }
  result.notes.push(`SYSTEM messages: ${String(systemTotal)}`);
  const after = await queueCounts(ctx.queues);
  const newFailed = [META_INBOUND_QUEUE, AI_REPLY_DEBOUNCE_QUEUE].map(
    (name) => (after.get(name)?.failed ?? 0) - (failedBefore.get(name)?.failed ?? 0),
  );
  check(
    result,
    '0 failed jobs (meta-inbound, ai-reply-debounce)',
    newFailed.every((n) => n === 0),
    `failed=${newFailed.map(String).join('/')}`,
  );
  return result;
}

const SubscriptionRowSchema = z.array(
  z.object({ plan: z.string(), status: z.string(), last: z.date().nullable() }),
);

async function scenarioPaddleStorm(ctx: Ctx): Promise<ScenarioResult> {
  const result = newScenario('3. Paddle idempotency & ordering storm');
  const tenant = tenantAt(ctx, 4);
  const now = Date.now();
  const sign = (raw: string): string => signPaddlePayload(raw, ctx.paddleSecret, Date.now() / 1000);
  const post = (label: string, raw: string) =>
    ctx.http(label, '/api/v1/webhooks/paddle', {
      method: 'POST',
      raw,
      headers: { 'paddle-signature': sign(raw) },
    });

  // 3a. 40 concurrent copies of one event id.
  const dupId = `evt_stress_${ctx.runId}_dup`;
  const dupRaw = paddleSubscriptionEvent(
    tenant,
    dupId,
    new Date(now - 30 * 60_000),
    'active',
    'pri_mock_pro',
  );
  const dupResponses = await Promise.all(
    Array.from({ length: 40 }, () => post('POST /webhooks/paddle (dup)', dupRaw)),
  );
  result.samples.push(...dupResponses.map((r) => r.sample));
  const ledger: unknown = await ctx.admin.$queryRaw`
    SELECT count(*)::int AS n FROM billing_webhook_events WHERE event_id = ${dupId}`;
  const ledgerRows = CountRowSchema.parse(ledger)[0]?.n ?? -1;
  check(
    result,
    'ledger: exactly 1 row for duplicate id',
    ledgerRows === 1,
    `rows=${String(ledgerRows)}`,
  );

  // 3b. 10 distinct events with shuffled occurred_at, fired concurrently.
  const plans: { status: PaddleStatus; price: string; plan: string; dbStatus: string }[] = [
    { status: 'past_due', price: 'pri_mock_pro', plan: 'PRO', dbStatus: 'PAST_DUE' },
    { status: 'active', price: 'pri_mock_starter', plan: 'STARTER', dbStatus: 'ACTIVE' },
  ];
  const base = now - 20 * 60_000;
  const ordered = Array.from({ length: 10 }, (_, i) => {
    const newest = i === 9;
    const variant = plans[i % 2] ?? plans[0];
    const spec = newest
      ? {
          status: 'active' as const,
          price: 'pri_mock_business_vip',
          plan: 'BUSINESS_VIP',
          dbStatus: 'ACTIVE',
        }
      : variant;
    if (spec === undefined) throw new Error('unreachable');
    const occurredAt = new Date(base + i * 60_000);
    const eventId = `evt_stress_${ctx.runId}_ord_${String(i)}`;
    return {
      occurredAt,
      spec,
      raw: paddleSubscriptionEvent(tenant, eventId, occurredAt, spec.status, spec.price),
    };
  });
  // Deterministic Fisher–Yates shuffle (seeded LCG) so reruns are comparable.
  const shuffled = [...ordered];
  let seed = 42;
  for (let i = shuffled.length - 1; i > 0; i--) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    const j = seed % (i + 1);
    const a = shuffled[i];
    const b = shuffled[j];
    if (a === undefined || b === undefined) throw new Error('unreachable');
    shuffled[i] = b;
    shuffled[j] = a;
  }
  result.notes.push(
    `send order (by occurred_at rank): ${shuffled.map((e) => String(ordered.indexOf(e))).join(',')}`,
  );
  const orderedResponses = await Promise.all(
    shuffled.map((e) => post('POST /webhooks/paddle (ordered)', e.raw)),
  );
  result.samples.push(...orderedResponses.map((r) => r.sample));

  const errors = countStatus(result.samples, is5xx);
  const non200 = countStatus(result.samples, (s) => s !== 200);
  check(result, '0 x 5xx', errors === 0, `5xx=${String(errors)}`);
  check(result, 'all 50 x 200', non200 === 0, `non-200=${String(non200)}`);

  const subRows: unknown = await ctx.admin.$queryRaw`
    SELECT plan::text AS plan, status::text AS status, last_paddle_event_at AS last
    FROM subscriptions WHERE tenant_id = ${tenant.tenantId}::uuid`;
  const sub = SubscriptionRowSchema.parse(subRows)[0];
  const newest = ordered[9];
  if (newest === undefined) throw new Error('unreachable');
  check(
    result,
    'final state == newest occurred_at (ACTIVE / BUSINESS_VIP)',
    sub?.plan === newest.spec.plan &&
      sub.status === newest.spec.dbStatus &&
      sub.last?.getTime() === newest.occurredAt.getTime(),
    `plan=${sub?.plan ?? '?'} status=${sub?.status ?? '?'} last=${sub?.last?.toISOString() ?? 'null'}`,
  );
  const auditRows: unknown = await ctx.admin.$queryRaw`
    SELECT action AS action, count(*)::int AS n FROM audit_logs
    WHERE tenant_id = ${tenant.tenantId}::uuid
      AND metadata->>'eventId' LIKE ${`evt_stress_${ctx.runId}_%`}
    GROUP BY action ORDER BY action`;
  const audit = z.array(z.object({ action: z.string(), n: z.number() })).parse(auditRows);
  result.notes.push(`audit: ${audit.map((a) => `${a.action}=${String(a.n)}`).join(' ')}`);
  return result;
}

async function scenarioSse(ctx: Ctx): Promise<ScenarioResult> {
  const result = newScenario('4. SSE stream cap & fan-out');
  const base = ctx.env.STRESS_API_URL;
  const apiLogBefore = (await readLog(ctx.env.STRESS_API_LOG))?.length ?? 0;
  const streams: SseStream[] = [];
  const openTimed = async (tenant: StressTenant, label: string): Promise<SseStream> => {
    const started = performance.now();
    const s = await openSse(base, tenant.cookie, tenant.index);
    result.samples.push({
      label,
      status: s.status,
      ms: performance.now() - started,
      errorCode: null,
    });
    return s;
  };
  try {
    const opened = await Promise.all(
      ctx.tenants.flatMap((t) =>
        Array.from({ length: 4 }, () => openTimed(t, 'GET /inbox/stream')),
      ),
    );
    streams.push(...opened);
    const openOk = opened.filter((s) => s.status === 200).length;
    check(result, '20 streams opened (4 x 5 users)', openOk === 20, `200=${String(openOk)}`);

    const owner = tenantAt(ctx, 0);
    const fifth = await openTimed(owner, 'GET /inbox/stream (5th)');
    streams.push(fifth);
    const sixth = await openTimed(owner, 'GET /inbox/stream (6th)');
    streams.push(sixth);
    check(
      result,
      '5th stream for a user -> 200',
      fifth.status === 200,
      `status=${String(fifth.status)}`,
    );
    // Over the cap the newest tab wins: the user's oldest stream is ended.
    const ended = (): number => streams.filter((s) => s.ended).length;
    const deadline = performance.now() + 2_000;
    while (performance.now() < deadline && ended() < 1) await sleep(20);
    check(
      result,
      '6th stream for a user -> 200, oldest one ended',
      sixth.status === 200 && ended() === 1,
      `status=${String(sixth.status)} ended=${String(ended())}`,
    );

    // Let the shared Redis subscriber finish SUBSCRIBE for every tenant channel.
    await sleep(500);

    const fanout = await Promise.all(
      ctx.tenants.map(async (tenant) => {
        const raw = waTextPayload(
          tenant.phoneNumberId,
          `1666${String(tenant.index)}0${ctx.runId.replace(/\D/gu, '').slice(-6).padStart(6, '0')}`,
          `SSE probe ${String(tenant.index)}`,
          `wamid.stress-${ctx.runId}-sse-${String(tenant.index)}`,
          'Hello from the SSE probe',
        );
        const sent = performance.now();
        const res = await ctx.http('POST /webhooks/meta (sse probe)', '/api/v1/webhooks/meta', {
          method: 'POST',
          raw,
          headers: { 'x-hub-signature-256': signMetaPayload(raw, ctx.metaSecret) },
        });
        result.samples.push(res.sample);
        const mine = streams.filter(
          (s) => s.tenantIndex === tenant.index && s.status === 200 && !s.ended,
        );
        const deadline = sent + 5_000;
        const firstEvent = (s: SseStream): SseEvent | undefined =>
          s.events.find((e) => e.type === 'message.created' && e.receivedAt >= sent);
        while (performance.now() < deadline && !mine.every((s) => firstEvent(s) !== undefined)) {
          await sleep(5);
        }
        const latencies = mine.map((s) => {
          const e = firstEvent(s);
          return e === undefined ? Number.POSITIVE_INFINITY : e.receivedAt - sent;
        });
        return { tenant: tenant.index, streams: mine.length, max: Math.max(...latencies) };
      }),
    );
    const worst = Math.max(...fanout.map((f) => f.max));
    check(
      result,
      'SSE delivery to every stream < 500ms (webhook -> worker -> Redis -> SSE)',
      worst < 500,
      `max=${Number.isFinite(worst) ? fmtMs(worst) : 'TIMEOUT'}`,
    );
    result.notes.push(
      `fan-out max per tenant: ${fanout
        .map(
          (f) =>
            `t${String(f.tenant)}(${String(f.streams)})=${Number.isFinite(f.max) ? fmtMs(f.max) : 'TIMEOUT'}`,
        )
        .join(' ')}`,
    );
  } finally {
    for (const s of streams) s.abort();
    await Promise.all(streams.map((s) => s.finished));
  }
  const streamErrors = streams.filter((s) => s.error !== null).length;
  check(result, 'streams closed cleanly', streamErrors === 0, `errors=${String(streamErrors)}`);

  // Per-user counters must be released after abort: a fresh 5 must all open.
  await sleep(300);
  const reopened: SseStream[] = [];
  try {
    for (let i = 0; i < 5; i++)
      reopened.push(await openTimed(tenantAt(ctx, 0), 'GET /inbox/stream (reopen)'));
  } finally {
    for (const s of reopened) s.abort();
    await Promise.all(reopened.map((s) => s.finished));
  }
  const reopenOk = reopened.filter((s) => s.status === 200).length;
  check(
    result,
    'cap counter released after abort (5/5 reopen)',
    reopenOk === 5,
    `200=${String(reopenOk)}`,
  );

  const ready = await ctx.http('GET /health/ready', '/health/ready');
  check(
    result,
    'API ready after stream teardown',
    ready.sample.status === 200,
    `status=${String(ready.sample.status)}`,
  );
  const unexpected = countStatus(result.samples, (s) => s !== 200 && s !== 429);
  check(result, '0 unexpected statuses', unexpected === 0, `count=${String(unexpected)}`);
  const apiLog = await readLog(ctx.env.STRESS_API_LOG);
  if (apiLog !== null) {
    const errLines = apiLog
      .slice(Math.max(0, apiLogBefore - 1))
      .filter((l) => ERROR_LOG_PATTERN.test(l)).length;
    check(
      result,
      '0 API error-level log lines during scenario',
      errLines === 0,
      `lines=${String(errLines)}`,
    );
  }
  return result;
}

const MIXED_ENDPOINTS = [
  { label: 'GET /dashboard/summary', path: '/api/v1/dashboard/summary' },
  { label: 'GET /inbox/conversations', path: '/api/v1/inbox/conversations' },
  { label: 'GET /bookings', path: '/api/v1/bookings' },
  { label: 'GET /billing', path: '/api/v1/billing' },
] as const;

async function scenarioMixedLoad(ctx: Ctx): Promise<ScenarioResult> {
  const seconds = ctx.env.STRESS_MIXED_SECONDS;
  const result = newScenario(`5. Sustained mixed load (${String(seconds)}s, 40 VUs)`);
  const apiLogBefore = (await readLog(ctx.env.STRESS_API_LOG))?.length ?? 0;
  const started = performance.now();
  const deadline = started + seconds * 1_000;
  // RSS timeline: t=0, then every 10 s until the load stops (memory plateau vs. linear growth).
  const rssTimeline: string[] = [];
  const sampleRss = async (): Promise<void> => {
    const t = Math.round((performance.now() - started) / 1_000);
    const [api, worker] = await Promise.all([
      rssMb(ctx.env.STRESS_API_PID),
      rssMb(ctx.env.STRESS_WORKER_PID),
    ]);
    const mb = (v: number | null): string => (v === null ? 'n/a' : `${v.toFixed(1)}MB`);
    rssTimeline.push(`t=${String(t)}s api=${mb(api)} worker=${mb(worker)}`);
  };
  await sampleRss();
  const sampler = (async () => {
    for (let i = 1; started + i * 10_000 <= deadline; i++) {
      await sleep(started + i * 10_000 - performance.now());
      await sampleRss();
    }
  })();
  await Promise.all(
    Array.from({ length: 40 }, async (_, vu) => {
      const tenant = tenantAt(ctx, vu % ctx.tenants.length);
      let iter = 0;
      while (performance.now() < deadline) {
        const endpoint =
          MIXED_ENDPOINTS[(vu + iter) % MIXED_ENDPOINTS.length] ?? MIXED_ENDPOINTS[0];
        const res = await ctx.http(endpoint.label, endpoint.path, { cookie: tenant.cookie });
        result.samples.push(res.sample);
        iter++;
      }
    }),
  );
  await sampler;
  result.notes.push(`RSS timeline: ${rssTimeline.join(' | ')}`);
  const errors = countStatus(result.samples, is5xx);
  const limited = countStatus(result.samples, (s) => s === 429);
  const p95 = percentile(
    result.samples.map((s) => s.ms),
    95,
  );
  check(result, '0 x 5xx', errors === 0, `5xx=${String(errors)}`);
  check(result, 'p95 < 300ms', p95 < 300, fmtMs(p95));
  result.notes.push(`429 responses (rate limits, reported only): ${String(limited)}`);
  result.notes.push(
    `throughput: ${(result.samples.length / seconds).toFixed(1)} req/s over ${String(result.samples.length)} requests`,
  );
  const apiLog = await readLog(ctx.env.STRESS_API_LOG);
  if (apiLog === null) {
    result.notes.push('Prisma pool timeouts: STRESS_API_LOG not set; only 5xx were checked');
    check(result, '0 Prisma pool timeouts (5xx proxy)', errors === 0, `5xx=${String(errors)}`);
  } else {
    const window = apiLog.slice(Math.max(0, apiLogBefore - 1));
    const poolTimeouts = window.filter((l) => POOL_TIMEOUT_PATTERN.test(l)).length;
    const errLines = window.filter((l) => ERROR_LOG_PATTERN.test(l)).length;
    check(
      result,
      '0 Prisma pool timeouts (P2024 in API log)',
      poolTimeouts === 0,
      `count=${String(poolTimeouts)}`,
    );
    result.notes.push(`API error-level log lines during scenario: ${String(errLines)}`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]): string =>
    `| ${cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  const sep = `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`;
  return [line(headers), sep, ...rows.map(line)].join('\n');
}

function latencyRow(name: string, samples: readonly Sample[]): string[] {
  const ms = samples.map((s) => s.ms);
  return [
    name,
    String(samples.length),
    fmtMs(percentile(ms, 50)),
    fmtMs(percentile(ms, 95)),
    fmtMs(percentile(ms, 99)),
    fmtMs(ms.length === 0 ? 0 : Math.max(...ms)),
    fmtHistogram(samples),
  ];
}

function printReport(
  results: readonly ScenarioResult[],
  before: Telemetry | null,
  after: Telemetry | null,
): void {
  const out: string[] = [];
  out.push('', '=== SCENARIO SUMMARY ===');
  out.push(
    table(
      ['Scenario', 'Reqs', 'p50', 'p95', 'p99', 'max', 'Statuses', 'Result'],
      results.map((r) => [
        ...latencyRow(r.name, r.samples),
        r.checks.every((c) => c.pass) ? 'PASS' : 'FAIL',
      ]),
    ),
  );
  for (const r of results) {
    out.push('', `--- ${r.name} ---`);
    const labels = [...new Set(r.samples.map((s) => s.label))];
    if (labels.length > 1) {
      out.push(
        table(
          ['Endpoint', 'Reqs', 'p50', 'p95', 'p99', 'max', 'Statuses'],
          labels.map((l) =>
            latencyRow(
              l,
              r.samples.filter((s) => s.label === l),
            ),
          ),
        ),
      );
    }
    for (const c of r.checks) out.push(`  [${c.pass ? 'PASS' : 'FAIL'}] ${c.name} — ${c.detail}`);
    for (const n of r.notes) out.push(`  note: ${n}`);
  }
  if (before !== null && after !== null) {
    out.push('', '=== DAY-2 RESOURCE TELEMETRY ===');
    const mb = (v: number | null): string => (v === null ? 'n/a' : `${v.toFixed(1)} MB`);
    out.push(
      table(
        ['Metric', before.label, after.label],
        [
          ['redis used_memory_human', before.redisUsedMemory, after.redisUsedMemory],
          ['redis used_memory_peak_human', before.redisPeakMemory, after.redisPeakMemory],
          [
            'redis stress-db keys',
            String(before.redisStressDbKeys),
            String(after.redisStressDbKeys),
          ],
          ['api RSS', mb(before.apiRssMb), mb(after.apiRssMb)],
          ['worker RSS', mb(before.workerRssMb), mb(after.workerRssMb)],
        ],
      ),
    );
    const pgKeys = [
      ...new Set([...before.pg, ...after.pg].map((r) => `${r.user} / ${r.state}`)),
    ].sort();
    const pgCount = (t: Telemetry, key: string): string =>
      String(t.pg.find((r) => `${r.user} / ${r.state}` === key)?.count ?? 0);
    out.push(
      '',
      "pg_stat_activity (this database, includes the runner's own migrator connection):",
    );
    out.push(
      table(
        ['role / state', before.label, after.label],
        pgKeys.map((k) => [k, pgCount(before, k), pgCount(after, k)]),
      ),
    );
    const q = (c: QueueCounts | undefined): string =>
      c === undefined
        ? 'n/a'
        : `w${String(c.waiting)} a${String(c.active)} d${String(c.delayed)} f${String(c.failed)} c${String(c.completed)}`;
    out.push('', 'BullMQ queues (w=waiting a=active d=delayed f=failed c=completed):');
    out.push(
      table(
        ['queue', before.label, after.label],
        QUEUE_NAMES.map((n) => [n, q(before.queues.get(n)), q(after.queues.get(n))]),
      ),
    );
  }
  say(out.join('\n'));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function cleanup(
  admin: PrismaClient,
  runId: string,
  registry: { tenantIds: string[]; emails: string[] },
): Promise<void> {
  const ids = registry.tenantIds;
  // bookings.resource_id is ON DELETE RESTRICT: bookings go first.
  await admin.$executeRaw`DELETE FROM bookings WHERE tenant_id = ANY(${ids}::uuid[])`;
  await admin.$executeRaw`DELETE FROM tenants WHERE id = ANY(${ids}::uuid[])`;
  await admin.$executeRaw`DELETE FROM users WHERE email LIKE ${`stress+${runId}-%`}`;
  await admin.$executeRaw`DELETE FROM billing_webhook_events WHERE event_id LIKE ${`evt_stress_${runId}_%`}`;
}

async function main(): Promise<number> {
  const env = loadStressEnv();
  const runId = `s${Date.now().toString(36)}`;
  const http = makeHttp(env.STRESS_API_URL);
  const admin = new PrismaClient({ datasources: { db: { url: env.DIRECT_URL } }, log: [] });
  const redis = new Redis(env.STRESS_REDIS_URL, { maxRetriesPerRequest: null });
  const queues = new Map<string, Queue>(
    QUEUE_NAMES.map((name) => [
      name,
      new Queue(name, { connection: redis, prefix: env.STRESS_BULLMQ_PREFIX }),
    ]),
  );
  const registry = { tenantIds: [] as string[], emails: [] as string[] };
  const results: ScenarioResult[] = [];
  let before: Telemetry | null = null;
  let after: Telemetry | null = null;
  let fatal: string | null = null;

  say(
    `stress run ${runId} -> ${env.STRESS_API_URL} (redis db ${String(redisDbIndex(env.STRESS_REDIS_URL))}, prefix "${env.STRESS_BULLMQ_PREFIX}")`,
  );
  try {
    const ready = await http('GET /health/ready', '/health/ready');
    if (ready.sample.status !== 200)
      throw new Error(`API not ready (HTTP ${String(ready.sample.status)})`);
    // Dedicated stress DB only (index >= 1 enforced): fresh rate-limit and queue state.
    await redis.flushdb();

    const tenants: StressTenant[] = [];
    for (let i = 0; i < TENANT_COUNT; i++)
      tenants.push(await createTenant(http, admin, runId, i, registry));
    say(
      `setup: ${String(tenants.length)} tenants ready (${tenants.map((t) => t.tenantId).join(', ')})`,
    );

    const ctx: Ctx = {
      env,
      http,
      admin,
      queues,
      tenants,
      runId,
      metaSecret: resolveMetaWebhookSecrets({ JWT_ACCESS_SECRET: env.JWT_ACCESS_SECRET }).appSecret,
      paddleSecret: resolvePaddleWebhookSecret({ JWT_ACCESS_SECRET: env.JWT_ACCESS_SECRET }),
    };

    before = await snapshot('before S1', env, redis, admin, queues);
    const scenarios: { name: string; run: () => Promise<ScenarioResult> }[] = [
      { name: '1. Booking race storm', run: () => scenarioBookingRace(ctx) },
      {
        name: '2. Meta webhook & debounce storm',
        run: () => scenarioMetaStorm(ctx, before?.queues ?? new Map<string, QueueCounts>()),
      },
      { name: '3. Paddle idempotency & ordering storm', run: () => scenarioPaddleStorm(ctx) },
      { name: '4. SSE stream cap & fan-out', run: () => scenarioSse(ctx) },
      { name: '5. Sustained mixed load', run: () => scenarioMixedLoad(ctx) },
    ];
    for (const scenario of scenarios) {
      say(`running ${scenario.name} ...`);
      try {
        results.push(await scenario.run());
      } catch (err: unknown) {
        const failed = newScenario(scenario.name);
        check(
          failed,
          'scenario completed',
          false,
          err instanceof Error ? err.message : 'unknown error',
        );
        results.push(failed);
      }
    }
    after = await snapshot('after S5', env, redis, admin, queues);
  } catch (err: unknown) {
    fatal = err instanceof Error ? err.message : 'unknown error';
  } finally {
    try {
      await cleanup(admin, runId, registry);
      say(`cleanup: removed ${String(registry.tenantIds.length)} stress tenants`);
    } catch (err: unknown) {
      sayErr(
        `cleanup FAILED (${err instanceof Error ? err.message : 'unknown error'}); leftover tenants: ${registry.tenantIds.join(', ')}; users: ${registry.emails.join(', ')}`,
      );
      fatal ??= 'cleanup failed';
    }
    await Promise.all([...queues.values()].map((q) => q.close()));
    await redis.quit();
    await admin.$disconnect();
  }

  printReport(results, before, after);
  if (fatal !== null) {
    sayErr(`\nFATAL: ${fatal}`);
    return 1;
  }
  const allPass = results.length === 5 && results.every((r) => r.checks.every((c) => c.pass));
  say(`\nOVERALL: ${allPass ? 'PASS' : 'FAIL'} (run ${runId})`);
  return allPass ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    sayErr(`stress runner crashed: ${err instanceof Error ? err.message : 'unknown error'}`);
    process.exitCode = 1;
  },
);
