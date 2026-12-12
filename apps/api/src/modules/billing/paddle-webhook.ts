import { prisma, resolveSubscriptionTenantByPaddle, withTenantContext } from '@stratosfera/db';
import type { Prisma } from '@stratosfera/db';
import {
  type PaddleEventEnvelope,
  PaddleEventEnvelopeSchema,
  PaddleHandledEventSchema,
  PaddleSubscriptionDataSchema,
  PaddleTransactionDataSchema,
  type PlanTier,
  type SubscriptionStatus,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { writeAudit } from '../shared/audit';
import { type PlanPriceMap, planForPrice } from './billing-provider';
import { verifyPaddleSignature } from './paddle-signature';
import { loadSubscription } from './quota.service';
import type { TenantLinkSigner } from './tenant-link';

export type PaddleIngestResult =
  | { status: 'unauthorized' }
  /** Valid signature but unusable payload: answered 200 so Paddle stops retrying. */
  | { status: 'invalid' }
  | { status: 'duplicate' }
  | { status: 'ignored' }
  /** No tenant could be resolved (no known ids, no valid signed link). */
  | { status: 'unlinked' }
  | { status: 'applied' | 'stale' | 'conflict' | 'unknown_price'; tenantId: string };

export interface PaddleWebhookIngestor {
  ingest(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    correlationId: string,
  ): Promise<PaddleIngestResult>;
}

export interface PaddleWebhookDeps {
  webhookSecret: string;
  prices: PlanPriceMap;
  tenantLink: TenantLinkSigner;
  logger: Logger;
  now: () => Date;
}

/** A normalized, validated subscription-affecting event. */
interface NormalizedEvent {
  eventId: string;
  eventType: string;
  occurredAt: Date;
  subscriptionId: string | null;
  customerId: string | null;
  customData: unknown;
  priceId: string | null;
  status: SubscriptionStatus | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  /** `null` → leave unchanged (transaction events). */
  cancelAtPeriodEnd: boolean | null;
}

function periodOf(period: { starts_at: string; ends_at: string } | null | undefined): {
  start: Date | null;
  end: Date | null;
} {
  if (period === null || period === undefined) return { start: null, end: null };
  return { start: new Date(period.starts_at), end: new Date(period.ends_at) };
}

const PADDLE_STATUS: Readonly<Record<string, SubscriptionStatus>> = {
  active: 'ACTIVE',
  trialing: 'TRIALING',
  past_due: 'PAST_DUE',
  canceled: 'CANCELED',
  // A paused subscription is not entitled to AI replies.
  paused: 'CANCELED',
};

/** Rows that must never be re-pointed to a different Paddle subscription. */
const LIVE_STATUSES: readonly SubscriptionStatus[] = ['ACTIVE', 'PAST_DUE'];

function normalize(envelope: PaddleEventEnvelope): NormalizedEvent | null {
  const base = {
    eventId: envelope.event_id,
    eventType: envelope.event_type,
    occurredAt: new Date(envelope.occurred_at),
  };
  if (envelope.event_type === 'transaction.completed') {
    const parsed = PaddleTransactionDataSchema.safeParse(envelope.data);
    if (!parsed.success) return null;
    const d = parsed.data;
    return {
      ...base,
      subscriptionId: d.subscription_id ?? null,
      customerId: d.customer_id ?? null,
      customData: d.custom_data ?? null,
      priceId: null,
      status: null,
      periodStart: periodOf(d.billing_period).start,
      periodEnd: periodOf(d.billing_period).end,
      cancelAtPeriodEnd: null,
    };
  }
  const parsed = PaddleSubscriptionDataSchema.safeParse(envelope.data);
  if (!parsed.success) return null;
  const d = parsed.data;
  const status = PADDLE_STATUS[d.status] ?? null;
  return {
    ...base,
    subscriptionId: d.id,
    customerId: d.customer_id,
    customData: d.custom_data ?? null,
    priceId: d.items[0]?.price.id ?? null,
    status,
    periodStart: periodOf(d.current_billing_period).start,
    periodEnd: periodOf(d.current_billing_period).end,
    cancelAtPeriodEnd: d.scheduled_change?.action === 'cancel',
  };
}

/**
 * Paddle Billing v2 notifications. Order of operations:
 *   1. HMAC (`Paddle-Signature`, ±5 min) over the raw bytes — 401 otherwise.
 *   2. Zod-validate the envelope and the event data.
 *   3. Resolve the tenant: the SQL resolver (known subscription / customer id)
 *      FIRST; a server-signed `custom_data` link only for a not-yet-linked
 *      subscription. Unsigned / forged `tenantId`s are never trusted.
 *   4. One tenant transaction: idempotency ledger insert → row lock →
 *      ordering guard (`occurred_at < last_paddle_event_at` → no change) →
 *      hijack guard (a live row is never re-pointed to another subscription) →
 *      update + audit.
 */
export function createPaddleWebhookIngestor(deps: PaddleWebhookDeps): PaddleWebhookIngestor {
  const { logger } = deps;

  /** Ledger insert outside tenant context (unknown tenant / ignored types). */
  async function recordGlobal(eventId: string, eventType: string): Promise<boolean> {
    const { count } = await prisma.billingWebhookEvent.createMany({
      data: [{ eventId, eventType }],
      skipDuplicates: true,
    });
    return count === 1;
  }

  async function resolveTenant(event: NormalizedEvent): Promise<string | null> {
    const known = await resolveSubscriptionTenantByPaddle(event.subscriptionId, event.customerId);
    if (known !== null) return known;
    return deps.tenantLink.verify(event.customData);
  }

  async function apply(
    tx: Prisma.TransactionClient,
    tenantId: string,
    event: NormalizedEvent,
    correlationId: string,
  ): Promise<PaddleIngestResult> {
    const { count } = await tx.billingWebhookEvent.createMany({
      data: [{ eventId: event.eventId, eventType: event.eventType, tenantId }],
      skipDuplicates: true,
    });
    if (count === 0) return { status: 'duplicate' };

    await loadSubscription(tx, tenantId, deps.now());
    // Serialize concurrent notifications for this tenant.
    await tx.$queryRaw`SELECT id FROM subscriptions WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    const sub = await tx.subscription.findUniqueOrThrow({ where: { tenantId } });
    const audit = (action: string, metadata: Prisma.InputJsonObject) =>
      writeAudit(tx, {
        tenantId,
        actorUserId: null,
        action,
        resourceType: 'subscription',
        resourceId: sub.id,
        metadata: { eventType: event.eventType, eventId: event.eventId, ...metadata },
        correlationId,
      });

    if (sub.lastPaddleEventAt !== null && event.occurredAt < sub.lastPaddleEventAt) {
      await audit('billing.webhook.stale_skipped', {
        occurredAt: event.occurredAt.toISOString(),
        lastAppliedAt: sub.lastPaddleEventAt.toISOString(),
      });
      return { status: 'stale', tenantId };
    }
    if (
      event.subscriptionId !== null &&
      sub.paddleSubscriptionId !== null &&
      sub.paddleSubscriptionId !== event.subscriptionId &&
      LIVE_STATUSES.includes(sub.status)
    ) {
      logger.warn(
        { tenantId, eventType: event.eventType, correlationId },
        'paddle event for a different subscription than the live one; skipped',
      );
      await audit('billing.webhook.conflict_skipped', {});
      return { status: 'conflict', tenantId };
    }

    let plan: PlanTier = sub.plan;
    if (event.priceId !== null) {
      const mapped = planForPrice(deps.prices, event.priceId);
      if (mapped === null) {
        logger.error(
          { tenantId, eventType: event.eventType, correlationId },
          'paddle price id is not mapped to a plan (check PADDLE_PRICE_*)',
        );
        await audit('billing.webhook.unknown_price', {});
        return { status: 'unknown_price', tenantId };
      }
      plan = mapped;
    }

    const status = event.status ?? sub.status;
    const updated = await tx.subscription.update({
      where: { tenantId },
      data: {
        plan,
        status,
        ...(status !== 'TRIALING' && { trialEndsAt: null }),
        ...(status === 'TRIALING' && event.periodEnd !== null && { trialEndsAt: event.periodEnd }),
        ...(event.subscriptionId !== null && { paddleSubscriptionId: event.subscriptionId }),
        ...(event.customerId !== null && { paddleCustomerId: event.customerId }),
        ...(event.priceId !== null && { paddlePriceId: event.priceId }),
        ...(event.periodStart !== null && { currentPeriodStart: event.periodStart }),
        ...(event.periodEnd !== null && { currentPeriodEnd: event.periodEnd }),
        ...(event.cancelAtPeriodEnd !== null && { cancelAtPeriodEnd: event.cancelAtPeriodEnd }),
        lastPaddleEventAt: event.occurredAt,
      },
      select: { plan: true, status: true, cancelAtPeriodEnd: true },
    });
    await audit('billing.subscription.updated', {
      previousPlan: sub.plan,
      previousStatus: sub.status,
      plan: updated.plan,
      status: updated.status,
      cancelAtPeriodEnd: updated.cancelAtPeriodEnd,
    });
    return { status: 'applied', tenantId };
  }

  return {
    async ingest(rawBody, signatureHeader, correlationId) {
      const verified = verifyPaddleSignature(
        rawBody,
        signatureHeader,
        deps.webhookSecret,
        deps.now().getTime(),
      );
      if (!verified.ok) {
        logger.warn({ reason: verified.reason, correlationId }, 'paddle webhook rejected');
        return { status: 'unauthorized' };
      }

      let json: unknown;
      try {
        json = JSON.parse(rawBody.toString('utf8'));
      } catch (err: unknown) {
        logger.error({ err, correlationId }, 'paddle webhook body is not JSON');
        return { status: 'invalid' };
      }
      const envelope = PaddleEventEnvelopeSchema.safeParse(json);
      if (!envelope.success) {
        logger.error({ correlationId }, 'paddle webhook envelope invalid');
        return { status: 'invalid' };
      }
      const { event_id: eventId, event_type: eventType } = envelope.data;

      if (!PaddleHandledEventSchema.safeParse(eventType).success) {
        const fresh = await recordGlobal(eventId, eventType);
        return { status: fresh ? 'ignored' : 'duplicate' };
      }
      const event = normalize(envelope.data);
      if (event === null) {
        logger.error({ eventType, correlationId }, 'paddle webhook data invalid');
        return { status: 'invalid' };
      }

      const tenantId = await resolveTenant(event);
      if (tenantId === null) {
        const fresh = await recordGlobal(eventId, eventType);
        if (fresh) {
          logger.warn({ eventType, correlationId }, 'paddle event could not be linked to a tenant');
        }
        return { status: fresh ? 'unlinked' : 'duplicate' };
      }

      const result = await withTenantContext(tenantId, (tx) =>
        apply(tx, tenantId, event, correlationId),
      );
      logger.info({ eventType, tenantId, status: result.status, correlationId }, 'paddle event');
      return result;
    },
  };
}
