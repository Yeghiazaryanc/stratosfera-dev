import type { Logger } from '../../lib/logger';
import type { MetaInboundQueue } from './meta-inbound-queue';
import { normalizeMetaWebhook } from './meta-normalizer';
import { verifyMetaSignature } from './meta-signature';

export type IngestResult =
  | { status: 'unauthorized' }
  | { status: 'invalid_json' }
  | { status: 'accepted'; enqueued: number; skipped: number };

export interface MetaWebhookIngestor {
  /**
   * Verify `X-Hub-Signature-256` over the exact raw bytes (fail-closed),
   * THEN parse + normalize + enqueue. Enqueue failures propagate so the route
   * answers 5xx and Meta redelivers.
   */
  ingest(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    correlationId: string,
  ): Promise<IngestResult>;
}

/** Millisecond clock that never repeats or goes backwards within this process. */
export function createMonotonicClock(now: () => number = Date.now): () => Date {
  let last = 0;
  return () => {
    last = Math.max(now(), last + 1);
    return new Date(last);
  };
}

export function createMetaWebhookIngestor(deps: {
  appSecret: string;
  queue: MetaInboundQueue;
  logger: Logger;
  clock?: () => Date;
}): MetaWebhookIngestor {
  const { appSecret, queue, logger } = deps;
  const clock = deps.clock ?? createMonotonicClock();
  return {
    async ingest(rawBody, signatureHeader, correlationId) {
      if (!verifyMetaSignature(rawBody, signatureHeader, appSecret)) {
        logger.warn(
          { correlationId, hasSignature: signatureHeader !== undefined },
          'meta webhook signature rejected',
        );
        return { status: 'unauthorized' };
      }
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch (err: unknown) {
        if (!(err instanceof SyntaxError)) throw err;
        logger.warn({ correlationId }, 'meta webhook body is not valid JSON');
        return { status: 'invalid_json' };
      }
      const { events, skipped } = normalizeMetaWebhook(payload);
      for (const event of events) {
        await queue.enqueue({ event, correlationId, receivedAt: clock().toISOString() });
      }
      // Ids / counts only: never message text or customer identifiers.
      logger.info({ correlationId, enqueued: events.length, skipped }, 'meta webhook accepted');
      return { status: 'accepted', enqueued: events.length, skipped };
    },
  };
}
