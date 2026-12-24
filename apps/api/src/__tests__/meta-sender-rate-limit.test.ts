import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_RATE_LIMITS, createRedisRateLimiter } from '../lib/rate-limiter';
import { sha256Hex } from '../modules/auth/tokens';
import {
  type MetaSenderRateLimit,
  hitMetaSenderRate,
  metaSenderRateKey,
} from '../modules/meta/sender-rate-limit';

const WA_SENDER = '37499000111';

describe('Meta sender rate-limit rule', () => {
  it('defaults to 20 messages per 10 minutes', () => {
    expect(DEFAULT_RATE_LIMITS.metaInboundSender).toEqual({ limit: 20, windowSec: 600 });
  });

  it('keys by (tenant, channel, SHA-256 of the sender), never the raw sender id', () => {
    const tenantId = randomUUID();
    const key = metaSenderRateKey(tenantId, 'WHATSAPP', WA_SENDER);
    expect(key).toBe(`meta-sender:${tenantId}:WHATSAPP:${sha256Hex(WA_SENDER)}`);
    expect(key).not.toContain(WA_SENDER);
    expect(metaSenderRateKey(tenantId, 'INSTAGRAM', WA_SENDER)).not.toBe(key);
  });
});

describe('Meta sender rate limit (real Redis)', () => {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl === undefined) throw new Error('REDIS_URL must be set for integration tests');
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  const prefix = `rl-meta-test-${randomUUID()}`;
  const budget: MetaSenderRateLimit = {
    limiter: createRedisRateLimiter(redis, prefix),
    rule: DEFAULT_RATE_LIMITS.metaInboundSender,
  };

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  it('allows 20 messages in the window and drops the 21st', async () => {
    const tenantId = randomUUID();
    const results = [];
    for (let i = 0; i < 21; i += 1) {
      results.push(await hitMetaSenderRate(budget, tenantId, 'WHATSAPP', WA_SENDER));
    }
    expect(results.slice(0, 20).every((r) => r.allowed)).toBe(true);
    expect(results[19]?.count).toBe(20);
    expect(results[20]).toMatchObject({ allowed: false, count: 21 });
    expect(results[20]?.retryAfterSec).toBeGreaterThan(0);
    expect(results[20]?.retryAfterSec).toBeLessThanOrEqual(600);
  });

  it('isolates budgets across senders, channels and tenants', async () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    for (let i = 0; i < 21; i += 1) {
      await hitMetaSenderRate(budget, tenantA, 'WHATSAPP', WA_SENDER);
    }
    expect((await hitMetaSenderRate(budget, tenantA, 'WHATSAPP', WA_SENDER)).allowed).toBe(false);

    const otherSender = await hitMetaSenderRate(budget, tenantA, 'WHATSAPP', '37499000222');
    const otherChannel = await hitMetaSenderRate(budget, tenantA, 'INSTAGRAM', WA_SENDER);
    const otherTenant = await hitMetaSenderRate(budget, tenantB, 'WHATSAPP', WA_SENDER);
    for (const result of [otherSender, otherChannel, otherTenant]) {
      expect(result).toMatchObject({ allowed: true, count: 1 });
    }
  });

  it('always sets an explicit TTL of at most 600 s, and stores no raw sender id', async () => {
    const tenantId = randomUUID();
    await hitMetaSenderRate(budget, tenantId, 'WHATSAPP', WA_SENDER);
    const key = `${prefix}:${metaSenderRateKey(tenantId, 'WHATSAPP', WA_SENDER)}`;
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(600);

    const keys = await redis.keys(`${prefix}:*`);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).not.toContain(WA_SENDER);
      expect(await redis.ttl(k)).toBeGreaterThan(0);
    }
  });
});
