import { randomUUID } from 'node:crypto';
import { AppError } from '@stratosfera/shared';
import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../lib/logger';
import { sseTenantChannel } from '../modules/inbox/inbox-events';
import {
  REPLACED_FRAME,
  type SseSink,
  createSseBroker,
  responseSink,
} from '../modules/inbox/sse-broker';
import { createFakePubSub } from './helpers/test-app';

const logger = createLogger({ level: 'silent' });

function sink(
  opts: { accept?: () => boolean } = {},
): SseSink & { chunks: string[]; ended: boolean; destroyed: boolean } {
  const state = { chunks: [] as string[], ended: false, destroyed: false };
  return {
    get chunks() {
      return state.chunks;
    },
    get ended() {
      return state.ended;
    },
    get destroyed() {
      return state.destroyed;
    },
    write(chunk: string) {
      state.chunks.push(chunk);
      return opts.accept?.() ?? true;
    },
    end() {
      state.ended = true;
    },
    destroy() {
      state.destroyed = true;
    },
  };
}

function event(conversationId: string | null = randomUUID()) {
  return JSON.stringify({ type: 'message.created', conversationId, at: new Date().toISOString() });
}

describe('SSE broker', () => {
  it('fans out only to streams of the published tenant (one subscription per tenant)', () => {
    const pubsub = createFakePubSub();
    const broker = createSseBroker({ subscriber: pubsub, logger });
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const a1 = sink();
    const a2 = sink();
    const b1 = sink();
    broker.register({ tenantId: tenantA, userId: 'u1' }, a1);
    broker.register({ tenantId: tenantA, userId: 'u2' }, a2);
    broker.register({ tenantId: tenantB, userId: 'u3' }, b1);
    expect(pubsub.channels).toEqual(
      new Set([sseTenantChannel(tenantA), sseTenantChannel(tenantB)]),
    );

    const conversationId = randomUUID();
    pubsub.publish(sseTenantChannel(tenantA), event(conversationId));
    expect(a1.chunks).toHaveLength(1);
    expect(a2.chunks).toHaveLength(1);
    expect(b1.chunks).toHaveLength(0);
    const frame = a1.chunks[0] ?? '';
    expect(frame.startsWith('event: message.created\ndata: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    expect(JSON.parse(frame.slice(frame.indexOf('data: ') + 6))).toMatchObject({
      type: 'message.created',
      conversationId,
    });
  });

  it('drops malformed / non-schema events instead of forwarding them', () => {
    const pubsub = createFakePubSub();
    const broker = createSseBroker({ subscriber: pubsub, logger });
    const tenantId = randomUUID();
    const s = sink();
    broker.register({ tenantId, userId: 'u1' }, s);
    pubsub.publish(sseTenantChannel(tenantId), 'not json');
    pubsub.publish(sseTenantChannel(tenantId), JSON.stringify({ type: 'x', phone: '+374' }));
    expect(s.chunks).toHaveLength(0);
  });

  it('replaces the oldest stream at the per-user cap (never rejects a new tab)', () => {
    const pubsub = createFakePubSub();
    const broker = createSseBroker({ subscriber: pubsub, logger, maxPerUser: 2 });
    const tenantId = randomUUID();
    const auth = { tenantId, userId: 'u1' };
    const oldest = sink();
    const middle = sink();
    const newest = sink();
    broker.register(auth, oldest);
    broker.register(auth, middle);
    expect(() => broker.register(auth, newest)).not.toThrow();

    expect(oldest.chunks).toEqual([REPLACED_FRAME]);
    expect(REPLACED_FRAME).toBe('event: replaced\ndata: {"reason":"max_connections"}\n\n');
    expect(oldest.ended).toBe(true);
    expect(middle.ended || newest.ended).toBe(false);
    expect(broker.stats()).toEqual({ tenants: 1, clients: 2 });

    // The evicted stream no longer receives events; the other two do.
    pubsub.publish(sseTenantChannel(tenantId), event());
    expect(oldest.chunks).toHaveLength(1);
    expect(middle.chunks).toHaveLength(1);
    expect(newest.chunks).toHaveLength(1);
  });

  it('caps per user only: another user is never evicted', () => {
    const broker = createSseBroker({ subscriber: createFakePubSub(), logger, maxPerUser: 1 });
    const tenantId = randomUUID();
    const other = sink();
    broker.register({ tenantId, userId: 'u2' }, other);
    broker.register({ tenantId, userId: 'u1' }, sink());
    broker.register({ tenantId, userId: 'u1' }, sink());
    expect(other.ended).toBe(false);
    expect(broker.stats().clients).toBe(2);
  });

  it('a detached stream frees its slot without evicting anyone', () => {
    const broker = createSseBroker({ subscriber: createFakePubSub(), logger, maxPerUser: 2 });
    const auth = { tenantId: randomUUID(), userId: 'u1' };
    const first = sink();
    const detach1 = broker.register(auth, first);
    const second = sink();
    broker.register(auth, second);
    detach1();
    broker.register(auth, sink());
    expect(second.ended).toBe(false);
    expect(broker.stats().clients).toBe(2);
  });

  it('destroys and detaches a stalled stream whose keepalive write fails (backpressure)', () => {
    vi.useFakeTimers();
    try {
      const broker = createSseBroker({
        subscriber: createFakePubSub(),
        logger,
        keepaliveMs: 1_000,
      });
      const stalled = sink({ accept: () => false });
      const healthy = sink();
      broker.register({ tenantId: randomUUID(), userId: 'u1' }, stalled);
      broker.register({ tenantId: randomUUID(), userId: 'u2' }, healthy);
      vi.advanceTimersByTime(1_100);
      expect(stalled.destroyed).toBe(true);
      expect(healthy.destroyed).toBe(false);
      expect(broker.stats().clients).toBe(1);
      vi.advanceTimersByTime(1_000);
      expect(stalled.chunks).toHaveLength(1);
      expect(healthy.chunks).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('unsubscribes a tenant when its last stream closes', () => {
    const pubsub = createFakePubSub();
    const broker = createSseBroker({ subscriber: pubsub, logger });
    const tenantId = randomUUID();
    const d1 = broker.register({ tenantId, userId: 'u1' }, sink());
    const d2 = broker.register({ tenantId, userId: 'u2' }, sink());
    d1();
    expect(pubsub.channels.has(sseTenantChannel(tenantId))).toBe(true);
    d2();
    d2(); // idempotent
    expect(pubsub.channels.has(sseTenantChannel(tenantId))).toBe(false);
    expect(broker.stats()).toEqual({ tenants: 0, clients: 0 });
  });

  it('sends keepalive comments and ends every stream on closeAll', () => {
    vi.useFakeTimers();
    try {
      const pubsub = createFakePubSub();
      const broker = createSseBroker({ subscriber: pubsub, logger, keepaliveMs: 1_000 });
      const s = sink();
      broker.register({ tenantId: randomUUID(), userId: 'u1' }, s);
      vi.advanceTimersByTime(2_100);
      expect(s.chunks.filter((c) => c === ': keepalive\n\n')).toHaveLength(2);
      broker.closeAll();
      expect(s.ended).toBe(true);
      // A stalled reader must not keep the socket (and the shutdown) open.
      expect(s.destroyed).toBe(true);
      expect(pubsub.channels.size).toBe(0);
      expect(() => broker.register({ tenantId: randomUUID(), userId: 'u2' }, sink())).toThrow(
        AppError,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('never writes to or ends a response that is already ended or destroyed', () => {
    const res = {
      writableEnded: false,
      destroyed: false,
      writes: [] as string[],
      ends: 0,
      write(chunk: string) {
        if (this.destroyed || this.writableEnded) throw new Error('write after end');
        this.writes.push(chunk);
        return true;
      },
      end() {
        if (this.writableEnded) throw new Error('double end');
        this.ends += 1;
        this.writableEnded = true;
      },
      destroy() {
        this.destroyed = true;
      },
    };
    const s = responseSink(res);
    expect(s.write('a')).toBe(true);
    res.destroyed = true; // client dropped before `close` detached the stream
    expect(s.write(': keepalive\n\n')).toBe(false);
    s.end();
    expect(res.ends).toBe(0);
    res.destroyed = false;
    s.end();
    s.end();
    expect(res.ends).toBe(1);
    expect(s.write('b')).toBe(false);
    expect(res.writes).toEqual(['a']);
  });

  it('a dropped stream does not break the broadcast to other tenant streams', () => {
    const pubsub = createFakePubSub();
    const broker = createSseBroker({ subscriber: pubsub, logger });
    const tenantId = randomUUID();
    const dropped = responseSink({
      writableEnded: false,
      destroyed: true,
      write: () => {
        throw new Error('ERR_STREAM_DESTROYED');
      },
      end: () => undefined,
      destroy: () => undefined,
    });
    const healthy = sink();
    broker.register({ tenantId, userId: 'u1' }, dropped);
    broker.register({ tenantId, userId: 'u2' }, healthy);
    expect(() => {
      pubsub.publish(sseTenantChannel(tenantId), event());
    }).not.toThrow();
    expect(healthy.chunks).toHaveLength(1);
    expect(broker.stats().clients).toBe(1);
  });

  it('a write that throws on a torn-down socket reports failure and destroys it', () => {
    let destroyed = 0;
    const s = responseSink({
      writableEnded: false,
      destroyed: false,
      write: () => {
        throw new Error('EPIPE');
      },
      end: () => undefined,
      destroy: () => {
        destroyed += 1;
      },
    });
    expect(s.write(': keepalive\n\n')).toBe(false);
    s.destroy();
    expect(destroyed).toBe(1);
  });
});
