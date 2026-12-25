import { randomUUID } from 'node:crypto';
import { type AddressInfo, type Server, type Socket, connect, createServer } from 'node:net';
import { ErrorResponseSchema } from '@stratosfera/shared';
import { CLIENT_IP_HEADER, signClientIp } from '@stratosfera/shared/server';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AppDeps } from '../app';
import { createLogger } from '../lib/logger';
import { type RateLimiter, createRedisRateLimiter } from '../lib/rate-limiter';
import {
  RATE_LIMIT_COMMAND_TIMEOUT_MS,
  closeRedis,
  createRateLimitRedisClient,
  createRedisClient,
} from '../lib/redis';
import {
  AUTH_COOKIE,
  TEST_PASSWORD,
  TestFixtures,
  buildTestApp,
  createCapturingLogger,
  createMemoryRateLimiter,
  getSetCookie,
} from './helpers/test-app';

const EDGE_SECRET = 'edge-proxy-test-secret-0123456789abcdef';
const REDIS_URL = z.string().parse(process.env.REDIS_URL);
const silent = createLogger({ level: 'silent' });
const fixtures = new TestFixtures();
const plainApp = buildTestApp();

afterAll(async () => {
  await fixtures.cleanup();
});

const signed = (ip: string, secret = EDGE_SECRET) => signClientIp(ip, secret, new Date());

/** Memory limiter that also records every key it was asked to count. */
function limitedApp(rateLimits: AppDeps['rateLimits'], overrides: Partial<AppDeps> = {}) {
  const memory = createMemoryRateLimiter();
  const keys: string[] = [];
  const rateLimiter: RateLimiter = {
    hit(key, limit, windowSec) {
      keys.push(key);
      return memory.hit(key, limit, windowSec);
    },
  };
  const app = buildTestApp({
    rateLimiter,
    edgeProxySecret: EDGE_SECRET,
    ...(rateLimits !== undefined && { rateLimits }),
    ...overrides,
  });
  return { app, keys };
}

function post(app: Express, route: string, body: object, clientIp?: string) {
  const req = request(app).post(`/api/v1/auth/${route}`).send(body);
  return clientIp === undefined ? req : req.set(CLIENT_IP_HEADER, clientIp);
}

const login = (app: Express, email: string, clientIp?: string) =>
  post(app, 'login', { email, password: 'Wrong-password-1' }, clientIp);

const LIMIT_2 = { limit: 2, windowSec: 900 };

describe('client IP signed by the web tier', () => {
  it('gives every client its own login bucket', async () => {
    const { app } = limitedApp({ loginIp: LIMIT_2 });
    const attacker = signed('203.0.113.1');
    expect((await login(app, fixtures.uniqueEmail('a'), attacker)).status).toBe(401);
    expect((await login(app, fixtures.uniqueEmail('b'), attacker)).status).toBe(401);
    const blocked = await login(app, fixtures.uniqueEmail('c'), attacker);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await login(app, fixtures.uniqueEmail('d'), signed('203.0.113.2'))).status).toBe(401);
  });

  it('counts one IPv6 /64 as one client', async () => {
    const { app } = limitedApp({ loginIp: LIMIT_2 });
    const statuses: number[] = [];
    for (const ip of ['2001:db8::1', '2001:db8::2', '2001:db8::3', '2001:db8:0:1::1']) {
      statuses.push((await login(app, 'x@test.stratosfera.dev', signed(ip))).status);
    }
    expect(statuses).toEqual([401, 401, 429, 401]);
  });

  it('falls back to the direct peer for a forged, stale or malformed header', async () => {
    const { logger, output } = createCapturingLogger();
    const { app, keys } = limitedApp({}, { logger });
    const headers = [
      signed('203.0.113.1', 'another-secret-0123456789abcdef012345'),
      signClientIp('203.0.113.2', EDGE_SECRET, new Date(Date.now() - 10 * 60_000)),
      '203.0.113.3',
    ];
    for (const header of headers) await login(app, 'x@test.stratosfera.dev', header);
    const ipKeys = keys.filter((k) => k.startsWith('login-ip:'));
    expect(ipKeys).toEqual(headers.map(() => 'login-ip:127.0.0.1'));
    expect(output().match(/security\.client_ip_signature_invalid/g)).toHaveLength(3);
    for (const header of headers) expect(output()).not.toContain(header);
  });

  it('ignores the header when no secret is configured', async () => {
    const memory = limitedApp({});
    const app = buildTestApp({
      rateLimiter: { hit: (...args) => (memory.keys.push(args[0]), allow()) },
    });
    await login(app, 'x@test.stratosfera.dev', signed('203.0.113.1'));
    expect(memory.keys[0]).toBe('login-ip:127.0.0.1');
  });
});

function allow() {
  return Promise.resolve({ allowed: true, count: 1, retryAfterSec: 1 });
}

describe('auth rate-limit buckets', () => {
  it('limits one account per client: other accounts and other clients are unaffected', async () => {
    const { app } = limitedApp({ loginIpEmail: LIMIT_2 });
    const { email } = await fixtures.registerOwner(plainApp, 'rl-victim');
    const attacker = signed('203.0.113.1');
    await login(app, email, attacker);
    // Every spelling of the address shares the bucket.
    await login(app, `  ${email.toUpperCase()} `, attacker);
    expect((await login(app, email, attacker)).status).toBe(429);
    expect((await login(app, fixtures.uniqueEmail('rl-other'), attacker)).status).toBe(401);
    const victim = await post(
      app,
      'login',
      { email, password: TEST_PASSWORD },
      signed('203.0.113.2'),
    );
    expect(victim.status).toBe(200);
  });

  it('does not let failed logins use up registrations', async () => {
    const { app } = limitedApp({ loginIp: LIMIT_2, register: LIMIT_2 });
    for (let i = 0; i < 3; i += 1) await login(app, 'x@test.stratosfera.dev');
    // 400 from validation: the request passed its own limiter.
    expect((await post(app, 'register', {})).status).toBe(400);
  });

  it.each(['login', 'forgot-password'])(
    '%s: answers 400 to a missing or invalid email and counts it against the IP only',
    async (route) => {
      const { app, keys } = limitedApp({
        loginIp: { limit: 4, windowSec: 900 },
        forgotPasswordIp: { limit: 4, windowSec: 900 },
      });
      const password = 'whatever-1';
      for (const email of [undefined, 42, ['a@b.co'], 'not-an-email']) {
        const res = await post(app, route, { email, password });
        expect(res.status).toBe(400);
        const { error } = ErrorResponseSchema.parse(res.body);
        expect(error.code).toBe('VALIDATION_ERROR');
        expect(error.fieldErrors?.email).toBeDefined();
        expect(error.correlationId).toBeDefined();
      }
      expect((await post(app, route, { password })).status).toBe(429);
      const bucket = route === 'login' ? 'login-ip' : 'forgot-ip';
      expect(keys).toEqual(Array.from({ length: 5 }, () => `${bucket}:127.0.0.1`));
    },
  );

  it('forgot-password: a rejected bucket stops before the next one is counted', async () => {
    const { app, keys } = limitedApp({
      forgotPasswordIp: { limit: 3, windowSec: 900 },
      forgotPasswordIpEmail: { limit: 1, windowSec: 3600 },
    });
    const email = fixtures.uniqueEmail('rl-order');
    const seen = async () => {
      keys.length = 0;
      const { status } = await post(app, 'forgot-password', { email });
      return [status, ...keys.map((k) => k.split(':')[0])];
    };
    expect(await seen()).toEqual([200, 'forgot-ip', 'forgot-ip-email', 'forgot-email']);
    expect(await seen()).toEqual([429, 'forgot-ip', 'forgot-ip-email']);
    expect(await seen()).toEqual([429, 'forgot-ip', 'forgot-ip-email']);
    expect(await seen()).toEqual([429, 'forgot-ip']);
  });

  it('forgot-password: one client cannot use up the shared bucket of an address', async () => {
    const { app } = limitedApp({
      forgotPasswordIpEmail: { limit: 1, windowSec: 3600 },
      forgotPasswordEmail: { limit: 2, windowSec: 3600 },
    });
    const email = fixtures.uniqueEmail('rl-shared');
    const forgot = async (ip: string) =>
      (await post(app, 'forgot-password', { email }, signed(ip))).status;
    for (let i = 0; i < 5; i += 1) await forgot('203.0.113.1');
    // The headers describe the caller's own bucket, not requests made by others.
    const second = await post(app, 'forgot-password', { email }, signed('203.0.113.2'));
    expect(second.status).toBe(200);
    expect(second.headers['ratelimit-limit']).toBe('1');
    expect(await forgot('203.0.113.3')).toBe(429);
  });

  it('logs failed logins with a stable account reference instead of the address', async () => {
    const { logger, output } = createCapturingLogger();
    const { app } = limitedApp({}, { logger });
    const email = fixtures.uniqueEmail('rl-log');
    const header = signed('203.0.113.1');
    await login(app, email, header);
    await login(app, email, header);
    const refs = [...output().matchAll(/"accountRef":"([0-9a-f]{16})"/g)].map((m) => m[1]);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toBe(refs[1]);
    expect(output()).toContain('security.login_failed');
    expect(output()).not.toContain(email);
    expect(output()).not.toContain('Wrong-password-1');
    expect(output()).not.toContain(header);
  });
});

describe('auth rate limits on real Redis', () => {
  const prefix = `rl-auth-${randomUUID()}`;
  const admin = createRedisClient(REDIS_URL, silent);
  const limiterClient = createRateLimitRedisClient(REDIS_URL, silent);

  afterAll(async () => {
    const keys = await admin.keys(`${prefix}:*`);
    if (keys.length > 0) await admin.del(...keys);
    await closeRedis(admin);
    await closeRedis(limiterClient);
  });

  it('stores every bucket with a TTL and without the email address', async () => {
    await vi.waitFor(() => {
      expect([admin.status, limiterClient.status]).toEqual(['ready', 'ready']);
    });
    const app = buildTestApp({ rateLimiter: createRedisRateLimiter(limiterClient, prefix) });
    const email = fixtures.uniqueEmail('rl-redis');
    expect((await login(app, email)).status).toBe(401);
    expect((await post(app, 'forgot-password', { email })).status).toBe(200);
    await post(app, 'register', {});
    await post(app, 'reset-password', {});
    const keys = await admin.keys(`${prefix}:*`);
    expect(keys.map((k) => k.split(':')[1]).sort()).toEqual([
      'forgot-email',
      'forgot-ip',
      'forgot-ip-email',
      'login-ip',
      'login-ip-email',
      'register-ip',
      'reset-ip',
    ]);
    expect(keys.join()).not.toContain('@');
    for (const key of keys) expect(await admin.ttl(key)).toBeGreaterThan(0);
  });
});

/** TCP proxy in front of the real Redis that can stop forwarding, like a stalled server. */
async function createStallingProxy() {
  const target = new URL(REDIS_URL);
  const sockets = new Set<Socket>();
  const clients = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port || '6379'), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
    }
    clients.add(client);
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('proxy has no port');
  const { port }: AddressInfo = address;
  return {
    url: `redis://127.0.0.1:${String(port)}${target.pathname}`,
    stall() {
      for (const client of clients) {
        client.unpipe();
        client.pause();
      }
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
}

describe('Redis outage', () => {
  /** Login fails closed and quickly; refresh does not depend on Redis at all. */
  async function expectDegraded(app: Express, refreshToken: string) {
    const startedAt = Date.now();
    const res = await login(app, 'x@test.stratosfera.dev');
    expect(res.status).toBe(503);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('SERVICE_UNAVAILABLE');
    expect(Date.now() - startedAt).toBeLessThan(RATE_LIMIT_COMMAND_TIMEOUT_MS + 1_000);
    const refresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${AUTH_COOKIE.REFRESH}=${refreshToken}`);
    expect(refresh.status).toBe(204);
    // The grace path (a replay of the same token) does not need Redis either.
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${AUTH_COOKIE.REFRESH}=${refreshToken}`);
    expect(replay.status).toBe(204);
  }

  it('stalled, then stopped: login answers 503 in about a second, refresh keeps working', async () => {
    const proxy = await createStallingProxy();
    const { logger, output } = createCapturingLogger();
    const client = createRateLimitRedisClient(proxy.url, logger);
    expect(client.options.enableOfflineQueue).toBe(false);
    expect(client.listenerCount('error')).toBeGreaterThan(0);
    try {
      await vi.waitFor(() => {
        expect(client.status).toBe('ready');
      });
      const app = buildTestApp({
        rateLimiter: createRedisRateLimiter(client, `rl-${randomUUID()}`),
      });
      const refreshTokens: string[] = [];
      for (const label of ['stalled', 'stopped']) {
        const { res } = await fixtures.registerOwner(app, `rl-${label}`);
        refreshTokens.push(getSetCookie(res, AUTH_COOKIE.REFRESH) ?? '');
      }

      proxy.stall();
      await expectDegraded(app, refreshTokens[0] ?? '');

      await proxy.stop();
      await vi.waitFor(() => {
        expect(output()).toContain('redis connection error');
      });
      await expectDegraded(app, refreshTokens[1] ?? '');
    } finally {
      client.disconnect();
      await proxy.stop();
    }
  });
});
