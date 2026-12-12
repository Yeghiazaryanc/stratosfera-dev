import { withTenantContext } from '@stratosfera/db';
import {
  OUTBOUND_WEBHOOKS_QUEUE,
  OUTBOUND_WEBHOOK_MAX_ATTEMPTS,
  type OutboundWebhookJobPayload,
  OutboundWebhookJobPayloadSchema,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import { type TokenCipher, TokenDecryptionError } from '../../lib/token-crypto';
import { writeAudit } from '../shared/audit';
import { type WebhookDeliverer, WebhookDeliveryError } from './outbound-webhook-delivery';

export interface WebhookTarget {
  url: string;
  secret: string | null;
}

/**
 * Short tenant TX: loads the configured webhook URL and decrypts the signing
 * secret. Returns null when no webhook is configured (anymore).
 */
export async function loadWebhookTarget(
  tenantId: string,
  cipher: TokenCipher,
): Promise<WebhookTarget | null> {
  const config = await withTenantContext(tenantId, (tx) =>
    tx.aiConfig.findUnique({
      where: { tenantId },
      select: { bookingWebhookUrl: true, bookingWebhookSecretEnc: true },
    }),
  );
  const url = config?.bookingWebhookUrl ?? null;
  if (url === null) return null;
  const secretEnc = config?.bookingWebhookSecretEnc ?? null;
  return { url, secret: secretEnc === null ? null : cipher.decrypt(secretEnc) };
}

export type WebhookOutcome =
  { status: 'delivered'; statusCode: number } | { status: 'skipped'; reason: 'not_configured' };

export interface WebhookProcessorDeps {
  deliver: WebhookDeliverer;
  cipher: TokenCipher;
  logger: Logger;
  /** 1-based attempt number of this run and the configured maximum. */
  attempt: number;
  maxAttempts: number;
}

async function auditOutcome(
  payload: OutboundWebhookJobPayload,
  action: 'webhook.delivered' | 'webhook.failed',
  details: { statusCode: number | null; attempt: number; errorCode?: string },
): Promise<void> {
  await withTenantContext(payload.tenantId, (tx) =>
    writeAudit(tx, {
      tenantId: payload.tenantId,
      actorUserId: null,
      action,
      resourceType: payload.bookingId === undefined ? 'ai_config' : 'booking',
      ...(payload.bookingId !== undefined && { resourceId: payload.bookingId }),
      // Ids and status only: never the body (customer PII), the URL or the secret.
      metadata: {
        event: payload.event,
        deliveryId: payload.deliveryId,
        statusCode: details.statusCode,
        attempt: details.attempt,
        ...(details.errorCode !== undefined && { errorCode: details.errorCode }),
      },
      correlationId: payload.correlationId,
    }),
  );
}

/**
 * TX (load + decrypt) → POST strictly outside any TX → TX (audit). Permanent
 * failures (SSRF policy, redirects, non-retryable 4xx, unreadable secret)
 * become `UnrecoverableError`; `webhook.failed` is audited only once the job
 * will not be retried.
 */
export async function processOutboundWebhookJob(
  payload: OutboundWebhookJobPayload,
  deps: WebhookProcessorDeps,
): Promise<WebhookOutcome> {
  let target: WebhookTarget | null;
  try {
    target = await loadWebhookTarget(payload.tenantId, deps.cipher);
  } catch (err: unknown) {
    if (!(err instanceof TokenDecryptionError)) throw err;
    await auditOutcome(payload, 'webhook.failed', {
      statusCode: null,
      attempt: deps.attempt,
      errorCode: 'SECRET_UNREADABLE',
    });
    throw new UnrecoverableError('Webhook signing secret cannot be decrypted');
  }
  if (target === null) return { status: 'skipped', reason: 'not_configured' };

  const logContext = {
    tenantId: payload.tenantId,
    deliveryId: payload.deliveryId,
    event: payload.event,
    bookingId: payload.bookingId,
    attempt: deps.attempt,
    correlationId: payload.correlationId,
  };
  try {
    const { statusCode } = await deps.deliver({
      url: target.url,
      secret: target.secret,
      event: payload.event,
      deliveryId: payload.deliveryId,
      body: payload.payload,
    });
    await auditOutcome(payload, 'webhook.delivered', { statusCode, attempt: deps.attempt });
    deps.logger.info({ ...logContext, statusCode }, 'outbound webhook delivered');
    return { status: 'delivered', statusCode };
  } catch (err: unknown) {
    if (!(err instanceof WebhookDeliveryError)) throw err;
    const final = !err.retryable || deps.attempt >= deps.maxAttempts;
    deps.logger.warn(
      { ...logContext, errorCode: err.code, statusCode: err.statusCode, final },
      'outbound webhook delivery failed',
    );
    if (final) {
      await auditOutcome(payload, 'webhook.failed', {
        statusCode: err.statusCode,
        attempt: deps.attempt,
        errorCode: err.code,
      });
    }
    if (!err.retryable) throw new UnrecoverableError(err.message);
    throw err;
  }
}

export interface OutboundWebhookWorker {
  worker: Worker<OutboundWebhookJobPayload, WebhookOutcome>;
  close(): Promise<void>;
}

export function createOutboundWebhookWorker(deps: {
  connection: Redis;
  prefix: string;
  deliver: WebhookDeliverer;
  cipher: TokenCipher;
  logger: Logger;
  concurrency?: number;
}): OutboundWebhookWorker {
  const processor = async (job: Job<unknown, WebhookOutcome>): Promise<WebhookOutcome> => {
    const parsed = OutboundWebhookJobPayloadSchema.safeParse(job.data);
    if (!parsed.success) {
      deps.logger.error({ jobId: job.id, queue: OUTBOUND_WEBHOOKS_QUEUE }, 'invalid webhook job');
      throw new UnrecoverableError('Invalid job payload');
    }
    return processOutboundWebhookJob(parsed.data, {
      deliver: deps.deliver,
      cipher: deps.cipher,
      logger: deps.logger,
      attempt: job.attemptsMade + 1,
      maxAttempts: job.opts.attempts ?? OUTBOUND_WEBHOOK_MAX_ATTEMPTS,
    });
  };
  const worker = new Worker<OutboundWebhookJobPayload, WebhookOutcome>(
    OUTBOUND_WEBHOOKS_QUEUE,
    processor,
    { connection: deps.connection, prefix: deps.prefix, concurrency: deps.concurrency ?? 5 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'outbound webhook worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
