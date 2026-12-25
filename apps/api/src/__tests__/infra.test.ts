import { randomUUID } from 'node:crypto';
import { EnvValidationError } from '@stratosfera/shared';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { loadApiEnv, loadWorkerEnv, resolveBillingMode } from '../config/env';
import { createRedisRateLimiter } from '../lib/rate-limiter';
import { signAccessToken, verifyAccessToken } from '../modules/auth/tokens';
import { TEST_ACCESS_SECRET } from './helpers/test-app';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('loadApiEnv', () => {
  it('rejects a JWT_ACCESS_SECRET shorter than 32 chars without echoing it', () => {
    const secret = 'x'.repeat(31);
    let caught: unknown;
    try {
      loadApiEnv({ ...BASE_ENV, JWT_ACCESS_SECRET: secret });
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    if (!(caught instanceof EnvValidationError)) return;
    expect(caught.invalidKeys).toContain('JWT_ACCESS_SECRET');
    expect(caught.message).not.toContain(secret);
  });

  it('accepts a 32-char secret and treats an empty OPENAI_API_KEY as unset', () => {
    const env = loadApiEnv({
      ...BASE_ENV,
      JWT_ACCESS_SECRET: 'y'.repeat(32),
      OPENAI_API_KEY: '',
      LLM_PROVIDER: '',
    });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.LLM_PROVIDER).toBeUndefined();
    expect(env.WEB_ORIGIN).toBe('http://localhost:3000');
  });

  it('parses TRUST_PROXY as loopback (default) or a hop count', () => {
    const base = { ...BASE_ENV, JWT_ACCESS_SECRET: 'y'.repeat(32) };
    expect(loadApiEnv(base).TRUST_PROXY).toBe('loopback');
    expect(loadApiEnv({ ...base, TRUST_PROXY: '' }).TRUST_PROXY).toBe('loopback');
    expect(loadApiEnv({ ...base, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toBe('loopback');
    expect(loadApiEnv({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    for (const bad of ['true', '-1', '6', '1.5', '10.0.0.0/8']) {
      expect(() => loadApiEnv({ ...base, TRUST_PROXY: bad })).toThrow(EnvValidationError);
    }
  });

  it('selects paddle billing only with credentials and then requires every PADDLE_* value', () => {
    const base = { ...BASE_ENV, JWT_ACCESS_SECRET: 'y'.repeat(32) };
    const env = loadApiEnv(base);
    expect(resolveBillingMode(env)).toBe('mock');
    expect(env.PADDLE_ENV).toBe('sandbox');
    let caught: unknown;
    try {
      loadApiEnv({ ...base, PADDLE_API_KEY: 'pdl_key', PADDLE_WEBHOOK_SECRET: 'pdl_whsec' });
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    if (!(caught instanceof EnvValidationError)) return;
    expect(caught.invalidKeys).toEqual(
      expect.arrayContaining([
        'PADDLE_CLIENT_TOKEN',
        'PADDLE_PRICE_STARTER',
        'PADDLE_PRICE_PRO',
        'PADDLE_PRICE_BUSINESS_VIP',
      ]),
    );
    expect(caught.message).not.toContain('pdl_key');
    expect(() => loadApiEnv({ ...base, FEEDBACK_TO_EMAIL: 'not-an-email' })).toThrow(
      EnvValidationError,
    );
  });
});

describe('production billing mode', () => {
  const base = { ...BASE_ENV, JWT_ACCESS_SECRET: 'y'.repeat(32) };
  const prod = {
    ...base,
    NODE_ENV: 'production',
    OAUTH_TOKEN_ENCRYPTION_KEY: 'k'.repeat(64),
    EDGE_PROXY_SECRET: 'e'.repeat(32),
  };
  const paddle = {
    PADDLE_API_KEY: 'pdl_key',
    PADDLE_WEBHOOK_SECRET: 'pdl_whsec',
    PADDLE_CLIENT_TOKEN: 'pdl_client',
    PADDLE_PRICE_STARTER: 'pri_1',
    PADDLE_PRICE_PRO: 'pri_2',
    PADDLE_PRICE_BUSINESS_VIP: 'pri_3',
  };

  for (const [name, load] of [
    ['api', loadApiEnv],
    ['worker', loadWorkerEnv],
  ] as const) {
    it(`${name}: refuses mock or incomplete Paddle billing in production`, () => {
      const partial = { ...paddle, PADDLE_WEBHOOK_SECRET: '' };
      for (const billing of [
        {},
        { BILLING_PROVIDER: '' },
        { BILLING_PROVIDER: 'mock' },
        { BILLING_PROVIDER: 'mock', ...paddle },
        partial,
        { BILLING_PROVIDER: 'paddle', ...partial },
      ]) {
        expect(() => load({ ...prod, ...billing })).toThrow(EnvValidationError);
      }
    });

    it(`${name}: accepts full Paddle config in production and mock elsewhere`, () => {
      expect(resolveBillingMode(load({ ...prod, ...paddle }))).toBe('paddle');
      for (const NODE_ENV of ['development', 'test']) {
        expect(resolveBillingMode(load({ ...base, NODE_ENV }))).toBe('mock');
      }
    });
  }

  function invalidKeys(source: Record<string, string>): readonly string[] {
    try {
      loadApiEnv(source);
    } catch (err: unknown) {
      if (err instanceof EnvValidationError) return err.invalidKeys;
      throw err;
    }
    return [];
  }

  it('api: requires EDGE_PROXY_SECRET (32+ characters) in production only', () => {
    const live = { ...prod, ...paddle };
    expect(invalidKeys(live)).toEqual([]);
    expect(invalidKeys({ ...live, EDGE_PROXY_SECRET: '' })).toEqual(['EDGE_PROXY_SECRET']);
    expect(invalidKeys({ ...live, EDGE_PROXY_SECRET: 'e'.repeat(31) })).toEqual([
      'EDGE_PROXY_SECRET',
    ]);
    expect(invalidKeys(base)).toEqual([]);
    // The worker never sees client addresses, so it does not need the secret.
    expect(() => loadWorkerEnv({ ...live, EDGE_PROXY_SECRET: '' })).not.toThrow();
  });

  it('api: requires GOOGLE_REDIRECT_URI on the exact WEB_ORIGIN in production', () => {
    const callback = '/api/v1/integrations/google/callback';
    const google = {
      ...paddle,
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      WEB_ORIGIN: 'https://stratosfera.io',
    };
    const load = (env: Record<string, string>, redirectOrigin: string) =>
      invalidKeys({ ...env, ...google, GOOGLE_REDIRECT_URI: `${redirectOrigin}${callback}` });
    expect(load(prod, 'https://stratosfera.io')).toEqual([]);
    for (const origin of [
      'https://api.stratosfera.io',
      'http://stratosfera.io',
      'https://stratosfera.io:8443',
    ]) {
      expect(load(prod, origin)).toEqual(['GOOGLE_REDIRECT_URI']);
    }
    expect(load(base, 'http://localhost:4000')).toEqual([]);
  });
});

describe('access tokens', () => {
  const ctx = { userId: randomUUID(), tenantId: randomUUID(), role: 'ADMIN' as const };

  it('round-trips claims and expires after 15 minutes', async () => {
    const issued = new Date('2026-12-14T08:00:00Z');
    const token = await signAccessToken(ctx, TEST_ACCESS_SECRET, issued);
    await expect(verifyAccessToken(token, TEST_ACCESS_SECRET, issued)).resolves.toEqual(ctx);
    const later = new Date(issued.getTime() + 15 * 60 * 1000 + 1000);
    await expect(verifyAccessToken(token, TEST_ACCESS_SECRET, later)).resolves.toBeNull();
  });

  it('rejects tokens signed with another key', async () => {
    const token = await signAccessToken(ctx, new TextEncoder().encode('z'.repeat(32)), new Date());
    await expect(verifyAccessToken(token, TEST_ACCESS_SECRET, new Date())).resolves.toBeNull();
  });
});

describe('Redis rate limiter (real Redis)', () => {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl === undefined) throw new Error('REDIS_URL must be set for integration tests');
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  const prefix = `rl-test-${randomUUID()}`;

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('counts hits, blocks over the limit and always sets a TTL', async () => {
    const limiter = createRedisRateLimiter(redis, prefix);
    const first = await limiter.hit('ip:1.2.3.4', 2, 60);
    const second = await limiter.hit('ip:1.2.3.4', 2, 60);
    const third = await limiter.hit('ip:1.2.3.4', 2, 60);
    expect([first.allowed, second.allowed, third.allowed]).toEqual([true, true, false]);
    expect(third.retryAfterSec).toBeGreaterThan(0);
    const ttl = await redis.ttl(`${prefix}:ip:1.2.3.4`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });
});
