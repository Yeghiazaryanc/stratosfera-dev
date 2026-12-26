import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { disconnectPrisma, prisma, withTenantContext } from '@stratosfera/db';
import { AUTH_COOKIE, type MemberRole, MeResponseSchema } from '@stratosfera/shared';
import { hashPassword } from '@stratosfera/shared/server';
import type { Express } from 'express';
import request from 'supertest';
import { type AppDeps, createApp } from '../../app';
import { createFileParser } from '../../lib/file-parsing/parser-process';
import { type Logger, createLogger } from '../../lib/logger';
import type { RateLimiter } from '../../lib/rate-limiter';
import { LocalFsObjectStorage, deriveUploadSigningKey } from '../../lib/storage/local-fs-storage';
import { createMediaPreprocessor } from '../../modules/ai/media-preprocessor';
import { MockEmbeddingProvider } from '../../modules/ai/mock-embedding-provider';
import { MockMediaProvider } from '../../modules/ai/mock-media-provider';
import type {
  EngagementScheduler,
  FollowUpTarget,
  ReviewTarget,
} from '../../modules/engagement/engagement-queue';
import type { IndexingQueue } from '../../modules/knowledge/indexing-queue';
import { MockLlmProvider } from '../../modules/ai/mock-provider';
import { createTokenCipher } from '../../lib/token-crypto';
import type { ReminderScheduler, ReminderTarget } from '../../modules/bookings/reminder-queue';
import { MockCalendarProvider } from '../../modules/calendar/mock-provider';
import type { OAuthStatePayload, OAuthStateStore } from '../../modules/calendar/oauth-state';
import { MockEmailProvider } from '../../modules/notifications/email-provider';
import type { PasswordResetQueue } from '../../modules/auth/password-reset-queue';
import {
  type WebhookDeliverer,
  type WebhookFetchFn,
  createWebhookDeliverer,
} from '../../modules/webhooks/outbound-webhook-delivery';
import type {
  EnqueueWebhookInput,
  OutboundWebhookScheduler,
} from '../../modules/webhooks/outbound-webhook-queue';
import {
  type FetchFn,
  type ResolveFn,
  type UrlFetcher,
  createUrlFetcher,
} from '../../modules/knowledge/url-fetcher';
import type { MetaInboundJobPayload, PasswordResetJobPayload } from '@stratosfera/shared';
import { createRecordingInboxPublisher } from '../../modules/inbox/inbox-events';
import { type PubSubSubscriber, createSseBroker } from '../../modules/inbox/sse-broker';
import type { MetaInboundQueue } from '../../modules/meta/meta-inbound-queue';
import { MockMetaProvider } from '../../modules/meta/mock-meta-provider';
import type { MetaWebhookSecrets } from '../../modules/meta/meta-signature';
import { MOCK_PRICE_IDS } from '../../modules/billing/billing-provider';
import type { BillingRuntime } from '../../modules/billing/factory';

/** Production logger config writing to memory; `output()` is everything logged so far. */
export function createCapturingLogger(): { logger: Logger; output: () => string } {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { logger: createLogger({ level: 'debug', destination }), output: () => lines.join('') };
}

export const TEST_META_SECRETS: MetaWebhookSecrets = {
  appSecret: 'test-meta-app-secret-0123456789abcdef',
  verifyToken: 'test-meta-verify-token',
};

/** Inbound queue stub that records payloads (suites needing the worker pass their own). */
export function createRecordingMetaInboundQueue(): MetaInboundQueue & {
  payloads: MetaInboundJobPayload[];
} {
  const payloads: MetaInboundJobPayload[] = [];
  return {
    payloads,
    enqueue(payload) {
      payloads.push(payload);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

/** In-process Pub/Sub: `publish` delivers synchronously to the broker's handler. */
export function createFakePubSub(): PubSubSubscriber & {
  channels: Set<string>;
  publish(channel: string, message: string): void;
} {
  const channels = new Set<string>();
  const handlers: ((channel: string, message: string) => void)[] = [];
  return {
    channels,
    subscribe(channel) {
      channels.add(channel);
      return Promise.resolve();
    },
    unsubscribe(channel) {
      channels.delete(channel);
      return Promise.resolve();
    },
    onMessage(handler) {
      handlers.push(handler);
    },
    publish(channel, message) {
      if (!channels.has(channel)) return;
      for (const handler of handlers) handler(channel, message);
    },
  };
}

export const TEST_PADDLE_WEBHOOK_SECRET = 'test-paddle-webhook-secret-0123456789abcdef';
export const TEST_FEEDBACK_EMAIL = 'feedback-inbox@test.stratosfera.dev';

/** Mock billing (instant switching) signed with a fixed test secret. */
export const TEST_BILLING_RUNTIME: BillingRuntime = {
  mode: 'mock',
  webhookSecret: TEST_PADDLE_WEBHOOK_SECRET,
  prices: MOCK_PRICE_IDS,
  paddleClientConfig: null,
  paddleProvider: null,
};

export const TEST_ACCESS_SECRET = new TextEncoder().encode(
  'test-secret-test-secret-test-secret-0123',
);
export const TEST_PASSWORD = 'Sup3rSecret!pass';

/** In-process fixed-window limiter (same contract as the Redis one). */
export function createMemoryRateLimiter(): RateLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    hit(key, limit, windowSec) {
      const nowMs = Date.now();
      const bucket = buckets.get(key);
      const current =
        bucket === undefined || bucket.resetAt <= nowMs
          ? { count: 0, resetAt: nowMs + windowSec * 1000 }
          : bucket;
      current.count += 1;
      buckets.set(key, current);
      return Promise.resolve({
        allowed: current.count <= limit,
        count: current.count,
        retryAfterSec: Math.ceil((current.resetAt - nowMs) / 1000),
      });
    },
  };
}

/** Per-suite temp storage dir with upload signing enabled. */
export function createTestStorage(): LocalFsObjectStorage {
  return new LocalFsObjectStorage({
    rootDir: path.join(os.tmpdir(), `stratosfera-test-storage-${randomUUID()}`),
    signingKey: deriveUploadSigningKey(TEST_ACCESS_SECRET),
  });
}

/** Forgot-password producer stub recording payloads; `onEnqueue` runs the job inline. */
export function createRecordingPasswordResetQueue(
  onEnqueue?: (payload: PasswordResetJobPayload) => Promise<unknown>,
): PasswordResetQueue & { payloads: PasswordResetJobPayload[] } {
  const payloads: PasswordResetJobPayload[] = [];
  return {
    payloads,
    async enqueue(payload) {
      payloads.push(payload);
      if (onEnqueue !== undefined) await onEnqueue(payload);
    },
    close: () => Promise.resolve(),
  };
}

/** Queue stub that records payloads (suites needing a real worker pass their own). */
export function createRecordingQueue(): IndexingQueue & { payloads: unknown[] } {
  const payloads: unknown[] = [];
  return {
    payloads,
    enqueue(payload) {
      payloads.push(payload);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

/** Test-only token cipher (distinct master secret from the access-token key). */
export const TEST_TOKEN_CIPHER = createTokenCipher('test-oauth-token-master-secret-0123456789');

/** In-process single-use state store (same NX / GETDEL contract as the Redis one). */
export function createMemoryOAuthStateStore(): OAuthStateStore {
  const entries = new Map<string, OAuthStatePayload>();
  return {
    save(nonce, payload) {
      if (entries.has(nonce)) return Promise.resolve(false);
      entries.set(nonce, payload);
      return Promise.resolve(true);
    },
    consume(nonce) {
      const payload = entries.get(nonce) ?? null;
      entries.delete(nonce);
      return Promise.resolve(payload);
    },
  };
}

/** Reminder scheduler stub recording scheduled / cancelled bookings. */
export function createRecordingReminderScheduler(): ReminderScheduler & {
  scheduled: ReminderTarget[];
  cancelled: string[];
} {
  const scheduled: ReminderTarget[] = [];
  const cancelled: string[] = [];
  return {
    scheduled,
    cancelled,
    schedule(target) {
      scheduled.push(target);
      return Promise.resolve([]);
    },
    cancel(bookingId) {
      cancelled.push(bookingId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

/** Engagement scheduler stub recording follow-ups / review checks. */
export function createRecordingEngagementScheduler(): EngagementScheduler & {
  followUps: FollowUpTarget[];
  cancelledFollowUps: string[];
  reviews: ReviewTarget[];
  cancelledReviews: string[];
} {
  const followUps: FollowUpTarget[] = [];
  const cancelledFollowUps: string[] = [];
  const reviews: ReviewTarget[] = [];
  const cancelledReviews: string[] = [];
  return {
    followUps,
    cancelledFollowUps,
    reviews,
    cancelledReviews,
    scheduleFollowUp(target) {
      followUps.push(target);
      return Promise.resolve();
    },
    cancelFollowUp(conversationId) {
      cancelledFollowUps.push(conversationId);
      return Promise.resolve();
    },
    scheduleReview(target) {
      reviews.push(target);
      return Promise.resolve(true);
    },
    cancelReview(bookingId) {
      cancelledReviews.push(bookingId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

/** Outbound webhook producer stub recording enqueued events (payload included). */
export function createRecordingWebhookScheduler(): OutboundWebhookScheduler & {
  enqueued: (EnqueueWebhookInput & { deliveryId: string })[];
} {
  const enqueued: (EnqueueWebhookInput & { deliveryId: string })[] = [];
  return {
    enqueued,
    enqueue(input) {
      const deliveryId = randomUUID();
      enqueued.push({ ...input, deliveryId });
      return Promise.resolve(deliveryId);
    },
    close: () => Promise.resolve(),
  };
}

export interface CapturedWebhookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * Real SSRF-checking webhook deliverer with the network faked: hostnames
 * resolve via `dnsTable` (default: a public IP) and every POST is captured.
 */
export function createFakeWebhookDeliverer(
  options: { status?: number; dnsTable?: Readonly<Record<string, string>> } = {},
): { deliver: WebhookDeliverer; requests: CapturedWebhookRequest[] } {
  const requests: CapturedWebhookRequest[] = [];
  const resolve: ResolveFn = (hostname) =>
    Promise.resolve([{ address: options.dnsTable?.[hostname] ?? FAKE_PUBLIC_IP, family: 4 }]);
  const fetchFn: WebhookFetchFn = (url, init) => {
    requests.push({ url, headers: init.headers, body: init.body });
    return Promise.resolve({ status: options.status ?? 200, cancel: () => Promise.resolve() });
  };
  return { deliver: createWebhookDeliverer({ resolve, fetchFn }), requests };
}

/** A public documentation-free address every fake hostname resolves to. */
export const FAKE_PUBLIC_IP = '93.184.216.34';

export interface FakePage {
  status?: number;
  contentType?: string;
  body?: string;
  location?: string;
}

function bytesOf(text: string): AsyncIterable<Uint8Array> {
  return ReadableStream.from([new Uint8Array(Buffer.from(text, 'utf8'))]);
}

/**
 * Real SSRF-checking `UrlFetcher` with the network faked: hostnames resolve
 * via `dnsTable` (default: a public IP) and responses come from `pages`.
 */
export function createFakeWebFetcher(
  pages: Readonly<Record<string, FakePage>>,
  dnsTable: Readonly<Record<string, string>> = {},
): UrlFetcher {
  const resolve: ResolveFn = (hostname) =>
    Promise.resolve([{ address: dnsTable[hostname] ?? FAKE_PUBLIC_IP, family: 4 }]);
  const fetchFn: FetchFn = (url) => {
    const page = pages[url];
    if (page === undefined) {
      return Promise.resolve({
        status: 404,
        headers: new Headers({ 'content-type': 'text/html' }),
        body: bytesOf('not found'),
      });
    }
    const headers = new Headers({ 'content-type': page.contentType ?? 'text/html; charset=utf-8' });
    if (page.location !== undefined) headers.set('location', page.location);
    return Promise.resolve({
      status: page.status ?? 200,
      headers,
      body: bytesOf(page.body ?? ''),
    });
  };
  return createUrlFetcher({ resolve, fetchFn });
}

/** Real parser child processes, shared by the suites of one test file. */
export const testFileParser = createFileParser({ logger: createLogger({ level: 'silent' }) });

export function buildTestApp(overrides: Partial<AppDeps> = {}): Express {
  return createApp({
    logger: createLogger({ level: 'silent' }),
    checks: { postgres: () => Promise.resolve(), redis: () => Promise.resolve() },
    webOrigin: 'http://localhost:3000',
    accessSecret: TEST_ACCESS_SECRET,
    secureCookies: false,
    rateLimiter: createMemoryRateLimiter(),
    rateLimits: {
      loginIp: { limit: 1_000, windowSec: 900 },
      loginIpEmail: { limit: 1_000, windowSec: 900 },
      register: { limit: 1_000, windowSec: 900 },
      forgotPasswordIp: { limit: 1_000, windowSec: 900 },
      forgotPasswordIpEmail: { limit: 1_000, windowSec: 3600 },
      forgotPasswordEmail: { limit: 1_000, windowSec: 3600 },
      resetPassword: { limit: 1_000, windowSec: 900 },
      sandboxMessages: { limit: 1_000, windowSec: 300 },
      sandboxMedia: { limit: 1_000, windowSec: 600 },
      sandboxDayTrial: { limit: 1_000, windowSec: 86_400 },
      sandboxDayPaid: { limit: 1_000, windowSec: 86_400 },
      knowledgeIndex: { limit: 1_000, windowSec: 600 },
      knowledgeIndexDay: { limit: 1_000, windowSec: 86_400 },
      knowledgeEdit: { limit: 1_000, windowSec: 600 },
      knowledgeEditDay: { limit: 1_000, windowSec: 86_400 },
      templateApply: { limit: 1_000, windowSec: 600 },
      billingCheckout: { limit: 1_000, windowSec: 600 },
      knowledgeSearch: { limit: 1_000, windowSec: 300 },
      knowledgeUrlImport: { limit: 1_000, windowSec: 300 },
      servicesImport: { limit: 1_000, windowSec: 300 },
      webhookTest: { limit: 1_000, windowSec: 60 },
      metaSimulate: { limit: 1_000, windowSec: 60 },
      inboxSend: { limit: 1_000, windowSec: 60 },
      feedback: { limit: 1_000, windowSec: 3600 },
    },
    llmProvider: new MockLlmProvider(),
    mediaPreprocessor: createMediaPreprocessor(),
    mediaProvider: new MockMediaProvider(),
    embeddingProvider: new MockEmbeddingProvider(),
    objectStorage: createTestStorage(),
    indexingQueue: createRecordingQueue(),
    urlFetcher: createFakeWebFetcher({}),
    fileParser: testFileParser,
    calendarProvider: new MockCalendarProvider(),
    tokenCipher: TEST_TOKEN_CIPHER,
    oauthStateStore: createMemoryOAuthStateStore(),
    reminderScheduler: createRecordingReminderScheduler(),
    engagementScheduler: createRecordingEngagementScheduler(),
    outboundWebhookScheduler: createRecordingWebhookScheduler(),
    webhookDeliverer: createFakeWebhookDeliverer().deliver,
    emailProvider: new MockEmailProvider(),
    passwordResetQueue: createRecordingPasswordResetQueue(),
    metaProvider: new MockMetaProvider(),
    metaWebhookSecrets: TEST_META_SECRETS,
    metaInboundQueue: createRecordingMetaInboundQueue(),
    metaEmbeddedSignup: null,
    inboxPublisher: createRecordingInboxPublisher(),
    sseBroker: createSseBroker({
      subscriber: createFakePubSub(),
      logger: createLogger({ level: 'silent' }),
    }),
    billing: TEST_BILLING_RUNTIME,
    feedbackToEmail: TEST_FEEDBACK_EMAIL,
    ...overrides,
  });
}

/** Tracks everything a suite creates so it can be removed afterwards. */
export class TestFixtures {
  private readonly tenantIds = new Set<string>();
  private readonly emails = new Set<string>();

  uniqueEmail(label: string): string {
    const email = `${label}-${randomUUID()}@test.stratosfera.dev`;
    this.emails.add(email);
    return email;
  }

  trackTenant(id: string): void {
    this.tenantIds.add(id);
  }

  /** Registers a workspace through the API; returns a cookie-carrying agent. */
  async registerOwner(app: Express, label: string) {
    const agent = request.agent(app);
    const email = this.uniqueEmail(label);
    const res = await agent.post('/api/v1/auth/register').send({
      workspaceName: `Test ${label}`,
      fullName: `Owner ${label}`,
      email,
      password: TEST_PASSWORD,
    });
    if (res.status !== 201) {
      throw new Error(`register failed: ${String(res.status)} ${JSON.stringify(res.body)}`);
    }
    const me = MeResponseSchema.parse(res.body);
    this.trackTenant(me.tenant.id);
    return { agent, me, email, res };
  }

  /** Adds a member with `role` to an existing tenant and logs them in. */
  async addMemberAndLogin(app: Express, tenantId: string, role: MemberRole, label: string) {
    const email = this.uniqueEmail(label);
    const passwordHash = await hashPassword(TEST_PASSWORD);
    await withTenantContext(tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { email, passwordHash, fullName: `${role} ${label}` },
      });
      await tx.tenantMember.create({ data: { tenantId, userId: user.id, role } });
    });
    const agent = request.agent(app);
    const res = await agent.post('/api/v1/auth/login').send({ email, password: TEST_PASSWORD });
    if (res.status !== 200) {
      throw new Error(`login failed: ${String(res.status)} ${JSON.stringify(res.body)}`);
    }
    return { agent, me: MeResponseSchema.parse(res.body) };
  }

  async cleanup(): Promise<void> {
    for (const id of this.tenantIds) {
      await withTenantContext(id, (tx) => tx.tenant.deleteMany({ where: { id } }));
    }
    // users / refresh_tokens are global tables (no RLS); refresh tokens cascade.
    await prisma.user.deleteMany({ where: { email: { in: [...this.emails] } } });
    await disconnectPrisma();
  }
}

/** Extracts a cookie value from a response's Set-Cookie headers. */
export function getSetCookie(res: request.Response, name: string): string | undefined {
  const raw: unknown = res.headers['set-cookie'];
  const headers = Array.isArray(raw) ? raw.filter((h): h is string => typeof h === 'string') : [];
  for (const header of headers) {
    const [pair] = header.split(';');
    if (pair?.startsWith(`${name}=`)) return decodeURIComponent(pair.slice(name.length + 1));
  }
  return undefined;
}

export function getSetCookieHeader(res: request.Response, name: string): string | undefined {
  const raw: unknown = res.headers['set-cookie'];
  const headers = Array.isArray(raw) ? raw.filter((h): h is string => typeof h === 'string') : [];
  return headers.find((h) => h.startsWith(`${name}=`));
}

export { AUTH_COOKIE };
