import { Redis } from 'ioredis';
import type { Logger } from './logger';

/** Upper bound for any single producer-side Redis command (queue.add, DLQ add). */
export const BULL_PRODUCER_COMMAND_TIMEOUT_MS = 5_000;

/** Fail-fast options: no offline queue, one retry, bounded connect + command time. */
export const FAIL_FAST_REDIS_OPTIONS = {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 2_000,
  commandTimeout: BULL_PRODUCER_COMMAND_TIMEOUT_MS,
} as const;

/** Upper bound for one rate-limit check: a login must not hang on a stalled Redis. */
export const RATE_LIMIT_COMMAND_TIMEOUT_MS = 1_000;

export function createRedisClient(
  url: string,
  logger: Logger,
  options: { commandTimeout?: number } = {},
): Redis {
  const client = new Redis(url, {
    // Fail fast so readiness probes report degraded instead of hanging.
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 2_000,
    ...options,
  });
  client.on('error', (err: Error) => {
    logger.warn({ err: { name: err.name, message: err.message } }, 'redis connection error');
  });
  return client;
}

/**
 * Dedicated connection for the HTTP rate limiter. Kept apart from the shared
 * client (OAuth state, Pub/Sub publishing) and the BullMQ producers, so its
 * short timeout never fails their commands during a latency spike.
 */
export function createRateLimitRedisClient(url: string, logger: Logger): Redis {
  return createRedisClient(url, logger, { commandTimeout: RATE_LIMIT_COMMAND_TIMEOUT_MS });
}

export async function pingRedis(client: Redis): Promise<void> {
  await client.ping();
}

/** Graceful QUIT; force-disconnects if the connection is already broken. */
export async function closeRedis(client: Redis): Promise<void> {
  if (client.status === 'end') {
    return;
  }
  if (client.status !== 'ready') {
    client.disconnect();
    return;
  }
  await client.quit();
}

/**
 * Dedicated ioredis connection for BullMQ. Workers need
 * `maxRetriesPerRequest: null` (blocking commands must never time out);
 * producers fail fast so an API request never hangs on a Redis outage.
 * BullMQ owns these keys (job retention is bounded via removeOnComplete/Fail).
 */
export function createBullConnection(
  url: string,
  role: 'producer' | 'worker',
  logger: Logger,
): Redis {
  const client = new Redis(
    url,
    role === 'worker' ? { maxRetriesPerRequest: null } : FAIL_FAST_REDIS_OPTIONS,
  );
  client.on('error', (err: Error) => {
    logger.warn({ err: { name: err.name, message: err.message }, role }, 'bullmq redis error');
  });
  return client;
}

/**
 * Long-lived command client for background work (worker debounce scripts,
 * Pub/Sub publishing, the SSE subscriber): commands queue while connecting or
 * reconnecting instead of failing, and ioredis re-subscribes after a
 * reconnect. Not for readiness probes (use the fail-fast client there).
 */
export function createQueuedRedisClient(url: string, logger: Logger, role: string): Redis {
  const client = new Redis(url, {
    maxRetriesPerRequest: null,
    enableOfflineQueue: true,
    connectTimeout: 2_000,
  });
  client.on('error', (err: Error) => {
    logger.warn({ role, err: { name: err.name, message: err.message } }, 'redis connection error');
  });
  return client;
}

/** Dedicated Pub/Sub subscriber (a subscribed client cannot run other commands). */
export function createRedisSubscriber(url: string, logger: Logger): Redis {
  return createQueuedRedisClient(url, logger, 'sse-subscriber');
}
