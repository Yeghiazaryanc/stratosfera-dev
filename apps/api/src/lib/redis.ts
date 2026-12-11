import { Redis } from 'ioredis';
import type { Logger } from './logger';

export function createRedisClient(url: string, logger: Logger): Redis {
  const client = new Redis(url, {
    // Fail fast so readiness probes report degraded instead of hanging.
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 2_000,
  });
  client.on('error', (err: Error) => {
    logger.warn({ err: { name: err.name, message: err.message } }, 'redis connection error');
  });
  return client;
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
