import {
  AppError,
  INBOX_STREAM_KEEPALIVE_MS,
  INBOX_STREAM_MAX_PER_USER,
  INBOX_STREAM_REPLACED_EVENT,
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
  /** False when the frame could not be written or the socket is stalled (backpressure). */
  write(chunk: string): boolean;
  end(): void;
  /** Tears the socket down (stalled / dead client). */
  destroy(): void;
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
 * Sent to a user's oldest stream right before it is closed to make room for a
 * new one. Clients must not auto-reconnect on it (no eviction ping-pong).
 */
export const REPLACED_FRAME = `event: ${INBOX_STREAM_REPLACED_EVENT}\ndata: ${JSON.stringify({ reason: 'max_connections' })}\n\n`;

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
  destroy(): void;
}

/**
 * Sink over an HTTP response. A slow / dropped client may already be gone when
 * a broadcast or keepalive fires (before `close` detaches it): never write to,
 * or end, a response that is already ended or destroyed. A throwing write
 * (socket torn down underneath) reports failure instead of propagating.
 */
export function responseSink(res: SseResponseLike): SseSink {
  return {
    write: (chunk) => {
      if (res.writableEnded || res.destroyed) return false;
      try {
        return res.write(chunk);
      } catch (err: unknown) {
        if (err instanceof Error) return false;
        throw err;
      }
    },
    end: () => {
      if (!res.writableEnded && !res.destroyed) res.end();
    },
    destroy: () => {
      if (!res.destroyed) res.destroy();
    },
  };
}

export function createSseBroker(options: SseBrokerOptions) {
  const { subscriber, logger } = options;
  const maxPerUser = options.maxPerUser ?? INBOX_STREAM_MAX_PER_USER;
  const keepaliveMs = options.keepaliveMs ?? INBOX_STREAM_KEEPALIVE_MS;
  const byTenant = new Map<string, Set<Client>>();
  /** Open streams per user, oldest first (Set keeps insertion order). */
  const perUser = new Map<string, Set<Client>>();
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
    for (const client of [...clients]) send(client, frame);
  });

  /** Writes a frame; a failed or back-pressured write tears the stalled stream down. */
  function send(client: Client, frame: string): void {
    if (client.sink.write(frame)) return;
    client.sink.destroy();
    remove(client);
  }

  function clientCount(): number {
    let total = 0;
    for (const set of byTenant.values()) total += set.size;
    return total;
  }

  function ensureHeartbeat(): void {
    if (heartbeat !== null) return;
    heartbeat = setInterval(() => {
      const all = [...byTenant.values()].flatMap((set) => [...set]);
      for (const client of all) send(client, ': keepalive\n\n');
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
    const own = perUser.get(client.userId);
    own?.delete(client);
    if (own?.size === 0) perUser.delete(client.userId);
    if (set.size === 0) {
      byTenant.delete(client.tenantId);
      unsubscribeTenant(client.tenantId);
    }
    stopHeartbeatIfIdle();
  }

  /**
   * Registers a stream and returns its (idempotent) detach function. When the
   * user is at `maxPerUser`, the OLDEST stream is told it was `replaced` and
   * closed: a ghost stream left behind by a proxy (closed tab whose upstream
   * socket lingers) can never lock a live tab out, and memory stays bounded.
   */
  function register(auth: { tenantId: string; userId: string }, sink: SseSink): () => void {
    if (closed) throw new AppError('SERVICE_UNAVAILABLE', 'Server is shutting down');
    let own = perUser.get(auth.userId);
    while (own !== undefined && own.size >= maxPerUser) {
      const [oldest] = own;
      if (oldest === undefined) break;
      oldest.sink.write(REPLACED_FRAME);
      oldest.sink.end();
      remove(oldest);
      own = perUser.get(auth.userId);
    }
    const client: Client = { id: nextId++, tenantId: auth.tenantId, userId: auth.userId, sink };
    let set = byTenant.get(auth.tenantId);
    if (set === undefined) {
      set = new Set();
      byTenant.set(auth.tenantId, set);
      subscribeTenant(auth.tenantId);
    }
    set.add(client);
    if (own === undefined) {
      own = new Set();
      perUser.set(auth.userId, own);
    }
    own.add(client);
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
      // Either side may report the disconnect first (proxies vary); detach is idempotent.
      req.on('close', detach);
      res.on('close', detach);
    },

    stats(): { tenants: number; clients: number } {
      return { tenants: byTenant.size, clients: clientCount() };
    },

    /**
     * Graceful shutdown: ends every stream so `server.close()` can complete.
     * Does not wait for UNSUBSCRIBE: a stalled Redis must not hold it up.
     */
    closeAll(): void {
      closed = true;
      const tenants = [...byTenant.keys()];
      for (const set of byTenant.values()) {
        for (const { sink } of set) {
          sink.end();
          // A client that stopped reading would never let `end` flush.
          sink.destroy();
        }
      }
      byTenant.clear();
      perUser.clear();
      if (heartbeat !== null) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      for (const tenantId of tenants) unsubscribeTenant(tenantId);
    },
  };
}

export type SseBroker = ReturnType<typeof createSseBroker>;
