import { createHash } from 'node:crypto';
import {
  META_ECHO_PROCESSING_DELAY_MS,
  META_INBOUND_QUEUE,
  type MetaInboundJobPayload,
  MetaInboundJobPayloadSchema,
  type NormalizedMetaEvent,
} from '@stratosfera/shared';
import { type JobsOptions, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const META_INBOUND_JOB_NAME = 'meta-event';
/** 2 s exponential: about 8.5 min. Meta already got its 200, so it will not redeliver. */
export const META_INBOUND_MAX_ATTEMPTS = 9;
/** After about 30 s of failed media downloads the message is stored without the media. */
export const META_INBOUND_MEDIA_ATTEMPTS = 5;

/**
 * Deterministic, `:`-free job id: Meta retries / duplicate deliveries of the
 * same message collapse into one job (the DB unique index is the final guard).
 */
export function metaInboundJobId(event: NormalizedMetaEvent): string {
  const digest = createHash('sha256')
    .update(`${event.channelType}|${event.accountId}|${event.externalMessageId}`)
    .digest('hex');
  return `mi-${digest.slice(0, 40)}`;
}

export function metaInboundJobOptions(event: NormalizedMetaEvent): JobsOptions {
  return {
    jobId: metaInboundJobId(event),
    attempts: META_INBOUND_MAX_ATTEMPTS,
    backoff: { type: 'exponential', delay: 2_000 },
    // Echoes wait so our own Graph sends can store their externalMessageId first.
    ...(event.kind === 'echo' && { delay: META_ECHO_PROCESSING_DELAY_MS }),
    removeOnComplete: { age: 86_400, count: 5_000 },
    removeOnFail: { age: 7 * 86_400, count: 5_000 },
  };
}

/** Producer side of `meta-inbound` (used by the webhook route and the demo simulator). */
export interface MetaInboundQueue {
  enqueue(payload: MetaInboundJobPayload): Promise<void>;
  close(): Promise<void>;
}

export function createMetaInboundQueue(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): MetaInboundQueue {
  const queue = new Queue<MetaInboundJobPayload>(META_INBOUND_QUEUE, {
    connection: options.connection,
    prefix: options.prefix,
  });
  queue.on('error', (err: Error) => {
    options.logger.warn(
      { err: { name: err.name, message: err.message }, queue: queue.name },
      'bullmq queue error',
    );
  });
  return {
    async enqueue(payload) {
      const data = MetaInboundJobPayloadSchema.parse(payload);
      await queue.add(META_INBOUND_JOB_NAME, data, metaInboundJobOptions(data.event));
    },
    async close() {
      await queue.close();
    },
  };
}
