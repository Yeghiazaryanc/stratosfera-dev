import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Logger } from './logger';

/** Stable log field for alerting: Redis refuses new jobs once it is full. */
export const REDIS_MEMORY_ALERT = 'redis_memory_high';
export const REDIS_MEMORY_ALERT_RATIO = 0.7;
/** The alert fires again only after usage went below this. */
export const REDIS_MEMORY_REARM_RATIO = 0.6;
export const REDIS_MEMORY_CHECK_INTERVAL_MS = 60_000;

const MemoryInfoSchema = z.object({
  used_memory: z.coerce.number().int().nonnegative(),
  maxmemory: z.coerce.number().int().nonnegative(),
  maxmemory_policy: z.string(),
});
export type RedisMemoryInfo = z.infer<typeof MemoryInfoSchema>;

export function parseMemoryInfo(info: string): RedisMemoryInfo {
  const fields = info
    .split('\r\n')
    .filter((line) => line.includes(':'))
    .map((line): [string, string] => {
      const separator = line.indexOf(':');
      return [line.slice(0, separator), line.slice(separator + 1)];
    });
  return MemoryInfoSchema.parse(Object.fromEntries(fields));
}

export interface RedisMemoryMonitor {
  /** One check; `start` runs it at once and then every minute. */
  check(): Promise<void>;
  start(): void;
  stop(): void;
}

/**
 * Warns before Redis is full. Runs on a process timer, not as a BullMQ job: a
 * full Redis would reject the very job that should raise the alarm.
 */
export function createRedisMemoryMonitor(options: {
  redis: Pick<Redis, 'info'>;
  logger: Logger;
  intervalMs?: number;
}): RedisMemoryMonitor {
  const { redis, logger } = options;
  let armed = true;
  let running = false;
  let configChecked = false;
  let timer: NodeJS.Timeout | undefined;

  function checkConfig(info: RedisMemoryInfo): void {
    if (configChecked) return;
    configChecked = true;
    if (info.maxmemory_policy !== 'noeviction') {
      logger.warn(
        { policy: info.maxmemory_policy },
        'redis may evict keys; BullMQ needs maxmemory-policy noeviction',
      );
    }
    if (info.maxmemory === 0) logger.warn('redis has no maxmemory limit; memory alert is off');
  }

  async function check(): Promise<void> {
    // The client queues commands while Redis is away: never pile up checks.
    if (running) return;
    running = true;
    try {
      const info = parseMemoryInfo(await redis.info('memory'));
      checkConfig(info);
      if (info.maxmemory === 0) return;
      const ratio = info.used_memory / info.maxmemory;
      if (ratio < REDIS_MEMORY_REARM_RATIO) armed = true;
      if (ratio < REDIS_MEMORY_ALERT_RATIO || !armed) return;
      armed = false;
      logger.error(
        {
          alert: REDIS_MEMORY_ALERT,
          usedBytes: info.used_memory,
          maxBytes: info.maxmemory,
          usedPercent: Math.round(ratio * 100),
        },
        'redis memory is running out',
      );
    } catch (err: unknown) {
      logger.warn({ err }, 'redis memory check failed');
    } finally {
      running = false;
    }
  }

  return {
    check,
    start() {
      if (timer !== undefined) return;
      void check();
      timer = setInterval(() => void check(), options.intervalMs ?? REDIS_MEMORY_CHECK_INTERVAL_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
