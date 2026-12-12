import {
  AppError,
  INBOX_STREAM_KEEPALIVE_MS,
  INBOX_STREAM_MAX_PER_USER,
  type InboxStreamEvent,
  InboxStreamEventSchema,
} from '@stratosfera/shared';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { sseTenantChannel } from './inbox-events';

/** Minimal Pub/Sub surface the broker needs (Redis in prod, fake in tests). */
export interface PubSubSubscriber {
  subscribe(channel: string): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  onMessage(handler: (channel: string, message: string) => void): void;
}

export function createRedisPubSubSubscriber(redis: Redis): PubSubSubscriber {
  return {
    async subscribe(channel) {
      await redis.subscribe(channel);
    },
    async unsubscribe(channel) {
      await redis.unsubscribe(channel);
    },
    onMessage(handler) {
      redis.on('message', handler);
    },
  };
}

/** The subset of an Express response the broker writes to. */
export interface SseSink {
  write(chunk: string): boolean;
  end(): void;
}

interface Client {
  id: number;
  tenantId: string;
  userId: string;
  sink: SseSink;
}

export interface SseBrokerOptions {
  subscriber: PubSubSubscriber;
  logger: Logger;
  maxPerUser?: number;
  keepaliveMs?: number;
}

const TENANT_CHANNEL_PREFIX = sseTenantChannel('');

export function formatSseEvent(event: InboxStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Tenant-scoped SSE fan-out over ONE shared Redis subscriber connection per
 * API process: the first stream of a tenant subscribes `sse:tenant:<id>`, the
 * last one unsubscribes, so 100 open tabs never mean 100 Redis connections.
 */
/** The slice of a writable HTTP response the SSE sink needs. */
export interface SseResponseLike {
  readonly writableEnded: boolean;
  readonly destroyed: boolean;
  write(chunk: string): boolean;
  end(): void;
}

/**
 * Sink over an HTTP response. A slow / dropped client may already be gone when
 * a broadcast or keepalive fires (before `close` detaches it): never write to,
 * or end, a response that is already ended or destroyed.
 */
export function responseSink(res: SseResponseLike): SseSink {
  return {
    write: (chunk) => (res.writableEnded || res.destroyed ? false : res.write(chunk)),
    end: () => {
      if (!res.writableEnded && !res.destroyed) res.end();
    },
  };
}

export function createSseBroker(options: SseBrokerOptions) {
  const { subscriber, logger } = options;
  const maxPerUser = options.maxPerUser ?? INBOX_STREAM_MAX_PER_USER;
  const keepaliveMs = options.keepaliveMs ?? INBOX_STREAM_KEEPALIVE_MS;
  const byTenant = new Map<string, Set<Client>>();
  const perUser = new Map<string, number>();
  let nextId = 1;
  let heartbeat: NodeJS.Timeout | null = null;
  let closed = false;

  subscriber.onMessage((channel, message) => {
    if (!channel.startsWith(TENANT_CHANNEL_PREFIX)) return;
    const clients = byTenant.get(channel.slice(TENANT_CHANNEL_PREFIX.length));
    if (clients === undefined || clients.size === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) throw err;
      logger.warn({ channel }, 'dropping malformed inbox event');
      return;
    }
    const event = InboxStreamEventSchema.safeParse(parsed);
    if (!event.success) {
      logger.warn({ channel }, 'dropping invalid inbox event');
      return;
    }
    const frame = formatSseEvent(event.data);
    for (const client of clients) client.sink.write(frame);
  });

  function clientCount(): number {
    let total = 0;
    for (const set of byTenant.values()) total += set.size;
    return total;
  }

  function ensureHeartbeat(): void {
    if (heartbeat !== null) return;
    heartbeat = setInterval(() => {
      for (const set of byTenant.values())
        for (const client of set) client.sink.write(': keepalive\n\n');
    }, keepaliveMs);
    heartbeat.unref();
  }

  function stopHeartbeatIfIdle(): void {
    if (heartbeat !== null && clientCount() === 0) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }

  function subscribeTenant(tenantId: string): void {
    subscriber.subscribe(sseTenantChannel(tenantId)).catch((err: unknown) => {
      logger.warn({ err, tenantId }, 'inbox stream subscribe failed');
    });
  }

  function unsubscribeTenant(tenantId: string): void {
    subscriber.unsubscribe(sseTenantChannel(tenantId)).catch((err: unknown) => {
      logger.warn({ err, tenantId }, 'inbox stream unsubscribe failed');
    });
  }

  function remove(client: Client): void {
    const set = byTenant.get(client.tenantId);
    if (!set?.delete(client)) return;
    const remaining = (perUser.get(client.userId) ?? 1) - 1;
    if (remaining <= 0) perUser.delete(client.userId);
    else perUser.set(client.userId, remaining);
    if (set.size === 0) {
      byTenant.delete(client.tenantId);
      unsubscribeTenant(client.tenantId);
    }
    stopHeartbeatIfIdle();
  }

  /**
   * Registers a stream. Throws (before any byte is written) when the user
   * already has `maxPerUser` open streams. Returns the detach function.
   */
  function register(auth: { tenantId: string; userId: string }, sink: SseSink): () => void {
    if (closed) throw new AppError('SERVICE_UNAVAILABLE', 'Server is shutting down');
    const open = perUser.get(auth.userId) ?? 0;
    if (open >= maxPerUser) {
      throw new AppError('RATE_LIMITED', 'Too many open live inbox tabs. Close one and retry.');
    }
    const client: Client = { id: nextId++, tenantId: auth.tenantId, userId: auth.userId, sink };
    let set = byTenant.get(auth.tenantId);
    if (set === undefined) {
      set = new Set();
      byTenant.set(auth.tenantId, set);
      subscribeTenant(auth.tenantId);
    }
    set.add(client);
    perUser.set(auth.userId, open + 1);
    ensureHeartbeat();
    return () => {
      remove(client);
    };
  }

  return {
    register,

    /** Express adapter: SSE headers, flush, initial comment, cleanup on close. */
    attach(req: Request, res: Response, auth: { tenantId: string; userId: string }): void {
      const detach = register(auth, responseSink(res));
      res.status(200);
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.write('retry: 5000\n\n: connected\n\n');
      req.on('close', detach);
    },

    stats(): { tenants: number; clients: number } {
      return { tenants: byTenant.size, clients: clientCount() };
    },

    /** Graceful shutdown: end every stream so `server.close()` can complete. */
    async closeAll(): Promise<void> {
      closed = true;
      const tenants = [...byTenant.keys()];
      for (const set of byTenant.values()) for (const client of set) client.sink.end();
      byTenant.clear();
      perUser.clear();
      if (heartbeat !== null) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      await Promise.allSettled(tenants.map((t) => subscriber.unsubscribe(sseTenantChannel(t))));
    },
  };
}

export type SseBroker = ReturnType<typeof createSseBroker>;
