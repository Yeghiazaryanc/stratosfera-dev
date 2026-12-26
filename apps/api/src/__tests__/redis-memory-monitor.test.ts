import { describe, expect, it } from 'vitest';
import {
  REDIS_MEMORY_ALERT,
  createRedisMemoryMonitor,
  parseMemoryInfo,
} from '../lib/redis-memory-monitor';
import { createCapturingLogger } from './helpers/test-app';

const info = (used: number, max = 1_000, policy = 'noeviction') =>
  `# Memory\r\nused_memory:${String(used)}\r\nused_memory_human:1K\r\nmaxmemory:${String(max)}\r\nmaxmemory_policy:${policy}\r\n`;

function setup(replies: (string | Error)[]) {
  const { logger, output } = createCapturingLogger();
  const monitor = createRedisMemoryMonitor({
    redis: {
      info: () => {
        const reply = replies.shift();
        if (reply === undefined) return Promise.reject(new Error('unexpected check'));
        return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
      },
    },
    logger,
  });
  const alerts = () => output().split(REDIS_MEMORY_ALERT).length - 1;
  return { monitor, output, alerts };
}

describe('redis memory monitor', () => {
  it('parses INFO memory', () => {
    expect(parseMemoryInfo(info(42))).toEqual({
      used_memory: 42,
      maxmemory: 1_000,
      maxmemory_policy: 'noeviction',
    });
    expect(() => parseMemoryInfo('# Memory\r\n')).toThrow();
  });

  it('alerts once at 70% and again only after usage dropped below 60%', async () => {
    const { monitor, output, alerts } = setup(
      [699, 700, 900, 650, 750, 599, 700].map((used) => info(used)),
    );
    const seen: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      await monitor.check();
      seen.push(alerts());
    }
    expect(seen).toEqual([0, 1, 1, 1, 1, 1, 2]);
    expect(output()).toContain('"usedPercent":70');
  });

  it('reports an evicting policy and a missing limit once, without an alert', async () => {
    const { monitor, output, alerts } = setup([info(10, 0, 'allkeys-lru'), info(10, 0)]);
    await monitor.check();
    await monitor.check();
    expect(output().split('may evict keys').length - 1).toBe(1);
    expect(output().split('no maxmemory limit').length - 1).toBe(1);
    expect(alerts()).toBe(0);
  });

  it('survives a failed check', async () => {
    const { monitor, output, alerts } = setup([new Error('connection lost'), info(800)]);
    await monitor.check();
    expect(output()).toContain('redis memory check failed');
    await monitor.check();
    expect(alerts()).toBe(1);
  });
});
