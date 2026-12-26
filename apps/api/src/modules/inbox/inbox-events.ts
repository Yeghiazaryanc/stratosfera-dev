import type { InboxStreamEvent } from '@stratosfera/shared';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

/** Redis Pub/Sub channel fanning one tenant's Inbox events out to its SSE streams. */
export function sseTenantChannel(tenantId: string): string {
  return `sse:tenant:${tenantId}`;
}

export type InboxEventType = InboxStreamEvent['type'];

/**
 * Publishes ids-only Inbox events (no PII; clients refetch through the
 * authenticated API). Pub/Sub keeps no keys, so there is nothing to expire.
 */
export interface InboxEventPublisher {
  /**
   * Must never reject: callers publish after a customer message was sent, where
   * an error would make their job or client send it again.
   */
  publish(tenantId: string, type: InboxEventType, conversationId: string | null): Promise<void>;
}

export function createRedisInboxPublisher(redis: Redis, logger: Logger): InboxEventPublisher {
  return {
    async publish(tenantId, type, conversationId) {
      const event: InboxStreamEvent = { type, conversationId, at: new Date().toISOString() };
      try {
        await redis.publish(sseTenantChannel(tenantId), JSON.stringify(event));
      } catch (err: unknown) {
        // A missed real-time hint is recovered by the client's refetch on reconnect;
        // the message itself is already committed, so the job must not fail here.
        logger.warn({ err, tenantId, conversationId, type }, 'inbox event publish failed');
      }
    },
  };
}

/** In-memory publisher for tests. */
export function createRecordingInboxPublisher(): InboxEventPublisher & {
  events: { tenantId: string; type: InboxEventType; conversationId: string | null }[];
} {
  const events: { tenantId: string; type: InboxEventType; conversationId: string | null }[] = [];
  return {
    events,
    publish(tenantId, type, conversationId) {
      events.push({ tenantId, type, conversationId });
      return Promise.resolve();
    },
  };
}
