import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../lib/logger';
import { closeRedis, createRedisClient } from '../lib/redis';
import {
  DEBOUNCE_INFLIGHT_TTL_SEC,
  DEBOUNCE_KEY_TTL_SEC,
  type DebounceStore,
  createMemoryDebounceStore,
  createRedisDebounceStore,
  debounceKeys,
} from '../modules/meta/debounce-store';

const redis = createRedisClient(
  z.string().parse(process.env.REDIS_URL),
  createLogger({ level: 'silent' }),
);

beforeAll(async () => {
  // The fail-fast client has no offline queue: wait for the connection first.
  if (redis.status !== 'ready') {
    await new Promise<void>((resolve) => {
      redis.once('ready', () => {
        resolve();
      });
    });
  }
});

afterAll(async () => {
  await closeRedis(redis);
});

const implementations: [string, () => DebounceStore][] = [
  ['memory', () => createMemoryDebounceStore()],
  ['redis', () => createRedisDebounceStore(redis)],
];

describe.each(implementations)('DebounceStore (%s)', (_name, make) => {
  const ids = () => ({ tenantId: randomUUID(), conversationId: randomUUID() });

  it('collapses a burst: only the latest generation drains, in arrival order', async () => {
    const store = make();
    const { tenantId, conversationId } = ids();
    const g1 = await store.push(tenantId, conversationId, 'm1');
    const g2 = await store.push(tenantId, conversationId, 'm2');
    const g3 = await store.push(tenantId, conversationId, 'm3');
    expect([g1, g2, g3]).toEqual([1, 2, 3]);
    expect(await store.drain(tenantId, conversationId, g1)).toEqual({ status: 'superseded' });
    expect(await store.drain(tenantId, conversationId, g2)).toEqual({ status: 'superseded' });
    expect(await store.drain(tenantId, conversationId, g3)).toEqual({
      status: 'ready',
      messageIds: ['m1', 'm2', 'm3'],
      retry: false,
    });
  });

  it('is retry-durable: a retry of the same generation re-reads the inflight ids until ack', async () => {
    const store = make();
    const { tenantId, conversationId } = ids();
    await store.push(tenantId, conversationId, 'm1');
    const gen = await store.push(tenantId, conversationId, 'm2');
    const first = await store.drain(tenantId, conversationId, gen);
    expect(first).toMatchObject({ status: 'ready', messageIds: ['m1', 'm2'], retry: false });
    // Attempt 1 failed (LLM / Meta error) → BullMQ retries the same job.
    expect(await store.drain(tenantId, conversationId, gen)).toEqual({
      status: 'ready',
      messageIds: ['m1', 'm2'],
      retry: true,
    });
    await store.ack(tenantId, conversationId, gen);
    expect(await store.drain(tenantId, conversationId, gen)).toEqual({ status: 'empty' });
  });

  it('a newer message supersedes a failed generation and keeps its unanswered ids', async () => {
    const store = make();
    const { tenantId, conversationId } = ids();
    const gen1 = await store.push(tenantId, conversationId, 'm1');
    await store.drain(tenantId, conversationId, gen1); // m1 inflight, attempt fails
    const gen2 = await store.push(tenantId, conversationId, 'm2');
    expect(await store.drain(tenantId, conversationId, gen1)).toEqual({ status: 'superseded' });
    expect(await store.drain(tenantId, conversationId, gen2)).toEqual({
      status: 'ready',
      messageIds: ['m1', 'm2'],
      retry: false,
    });
  });

  it('cancel (human takeover) clears the buffer and supersedes pending jobs', async () => {
    const store = make();
    const { tenantId, conversationId } = ids();
    const gen = await store.push(tenantId, conversationId, 'm1');
    await store.cancel(tenantId, conversationId);
    expect(await store.drain(tenantId, conversationId, gen)).toEqual({ status: 'superseded' });
    const next = await store.push(tenantId, conversationId, 'm2');
    expect(await store.drain(tenantId, conversationId, next)).toMatchObject({ messageIds: ['m2'] });
  });
});

describe('Redis debounce keys always carry a TTL', () => {
  it('sets EXPIRE on the buffer, generation and inflight keys', async () => {
    const store = createRedisDebounceStore(redis);
    const tenantId = randomUUID();
    const conversationId = randomUUID();
    const keys = debounceKeys(tenantId, conversationId);
    const gen = await store.push(tenantId, conversationId, 'm1');
    const msgTtl = await redis.ttl(keys.msgs);
    const genTtl = await redis.ttl(keys.gen);
    expect(msgTtl).toBeGreaterThan(0);
    expect(msgTtl).toBeLessThanOrEqual(DEBOUNCE_KEY_TTL_SEC);
    expect(genTtl).toBeGreaterThan(0);
    await store.drain(tenantId, conversationId, gen);
    const inflightTtl = await redis.ttl(keys.inflight(gen));
    expect(inflightTtl).toBeGreaterThan(DEBOUNCE_KEY_TTL_SEC);
    expect(inflightTtl).toBeLessThanOrEqual(DEBOUNCE_INFLIGHT_TTL_SEC);
    await store.cancel(tenantId, conversationId);
    expect(await redis.ttl(keys.gen)).toBeGreaterThan(0);
    await store.ack(tenantId, conversationId, gen);
    expect(await redis.exists(keys.inflight(gen))).toBe(0);
  });
});
