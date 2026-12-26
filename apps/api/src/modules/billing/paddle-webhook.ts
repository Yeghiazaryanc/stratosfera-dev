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
  /** No tenant claim, and no id that matches one tenant: not recorded, 500 so Paddle retries. */
  | { status: 'unlinked' }
  /** `custom_data` claims a tenant without a valid signature: never linked, answered 200. */
  | { status: 'link_rejected' }
  /** `unknown_price` is not recorded either and is answered 500 (see `needsRedelivery`). */
  | { status: 'applied' | 'stale' | 'conflict' | 'unknown_price'; tenantId: string };

/** Outcomes left out of the idempotency ledger so a Paddle retry can still apply them. */
export function needsRedelivery(result: PaddleIngestResult): boolean {
  return result.status === 'unlinked' || result.status === 'unknown_price';
}

/** Thrown inside the tenant transaction so the ledger row rolls back with it. */
class UnknownPriceError extends Error {
  constructor() {
    super('Paddle price id is not mapped to a plan');
    this.name = 'UnknownPriceError';
  }
}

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

type TenantResolution =
  { status: 'resolved'; tenantId: string } | { status: 'link_rejected' } | { status: 'unlinked' };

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

/** Only these carry the subscription's status and plan, so only they order each other. */
function isSubscriptionEvent(event: NormalizedEvent): boolean {
  return event.eventType.startsWith('subscription.');
}

/** `custom_data` that names a tenant (or carries a signature), whether or not it verifies. */
function claimsTenant(customData: unknown): boolean {
  return (
    typeof customData === 'object' &&
    customData !== null &&
    ('tenantId' in customData || 'tenantSig' in customData)
  );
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

/**
 * Events that can end or suspend a subscription. `subscription.updated` is
 * included because Paddle also sends it for the same status changes.
 */
const NEGATIVE_LIFECYCLE_EVENTS: readonly string[] = [
  'subscription.canceled',
  'subscription.past_due',
  'subscription.paused',
  'subscription.updated',
];

/**
 * A retired price id must not keep an unpaid tenant entitled, so these events
 * apply their status and keep the plan. Anything that grants access stays strict.
 */
function toleratesUnknownPrice(event: NormalizedEvent): boolean {
  return (
    NEGATIVE_LIFECYCLE_EVENTS.includes(event.eventType) &&
    (event.status === 'PAST_DUE' || event.status === 'CANCELED')
  );
}

/** Stable log field for alerting: the customer pays twice until someone acts. */
export const DUPLICATE_SUBSCRIPTION_ALERT = 'duplicate_subscription';

/**
 * Statuses of a live Paddle subscription. A linked row in one of them is never
 * re-pointed, and an event with one of them for another id means a second one.
 */
const LIVE_STATUSES: readonly SubscriptionStatus[] = ['ACTIVE', 'TRIALING', 'PAST_DUE'];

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
 *   3. Resolve the tenant: known subscription id, then the server-signed
 *      `custom_data` link, then the customer id if exactly one tenant has it.
 *      An unsigned / forged `tenantId` is rejected without the customer
 *      fallback, so it can never land on another tenant.
 *   4. One tenant transaction: idempotency ledger insert → row lock →
 *      hijack guard (a live row is never re-pointed to another subscription) →
 *      ordering guard (`occurred_at < last_paddle_event_at` → no change) →
 *      update + audit. Only `subscription.*` events advance the ordering
 *      watermark: a transaction carries no status or plan, so it must never
 *      make an earlier-stamped activation look stale.
 *
 * An unlinked tenant or unmapped price leaves no ledger row, so Paddle's
 * retries (or a manual replay) apply the event once the cause is fixed. The
 * exception is a cancellation, pause or missed payment with an unmapped price:
 * its status is applied and the plan is kept (see `toleratesUnknownPrice`).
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

  async function resolveTenant(event: NormalizedEvent): Promise<TenantResolution> {
    const bySubscription = await resolveSubscriptionTenantByPaddle(event.subscriptionId, null);
    if (bySubscription !== null) return { status: 'resolved', tenantId: bySubscription };

    const signed = deps.tenantLink.verify(event.customData);
    if (signed !== null) return { status: 'resolved', tenantId: signed };
    if (claimsTenant(event.customData)) return { status: 'link_rejected' };

    // Workspaces can share a Paddle customer; the resolver returns null for those.
    const byCustomer = await resolveSubscriptionTenantByPaddle(null, event.customerId);
    if (byCustomer !== null) return { status: 'resolved', tenantId: byCustomer };
    return { status: 'unlinked' };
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

    // Before the ordering guard: a second paid subscription must never pass as "stale".
    if (
      event.subscriptionId !== null &&
      sub.paddleSubscriptionId !== null &&
      sub.paddleSubscriptionId !== event.subscriptionId &&
      LIVE_STATUSES.includes(sub.status)
    ) {
      const fields = {
        tenantId,
        eventType: event.eventType,
        subscriptionId: event.subscriptionId,
        liveSubscriptionId: sub.paddleSubscriptionId,
        correlationId,
      };
      if (event.status !== null && LIVE_STATUSES.includes(event.status)) {
        logger.error(
          { alert: DUPLICATE_SUBSCRIPTION_ALERT, ...fields },
          'workspace has a second live paddle subscription; check it in paddle by hand',
        );
      } else {
        // Late cancellation or pause of an old subscription, or a bare transaction.
        logger.warn(fields, 'paddle event for a different subscription than the live one; skipped');
      }
      await audit('billing.webhook.conflict_skipped', { subscriptionId: event.subscriptionId });
      return { status: 'conflict', tenantId };
    }
    if (sub.lastPaddleEventAt !== null && event.occurredAt < sub.lastPaddleEventAt) {
      await audit('billing.webhook.stale_skipped', {
        occurredAt: event.occurredAt.toISOString(),
        lastAppliedAt: sub.lastPaddleEventAt.toISOString(),
      });
      return { status: 'stale', tenantId };
    }

    let plan: PlanTier = sub.plan;
    if (event.priceId !== null) {
      const mapped = planForPrice(deps.prices, event.priceId);
      if (mapped !== null) {
        plan = mapped;
      } else if (toleratesUnknownPrice(event)) {
        logger.warn(
          {
            eventId: event.eventId,
            eventType: event.eventType,
            priceId: event.priceId,
            tenantId,
            correlationId,
          },
          'paddle price id is not mapped to a plan; status applied, plan kept',
        );
      } else {
        throw new UnknownPriceError();
      }
    }

    const ordersEvents = isSubscriptionEvent(event);
    // Transactions do not move the watermark, so two of them can arrive out of
    // order: they may only move the billing period forward.
    const appliesPeriod =
      ordersEvents ||
      sub.currentPeriodEnd === null ||
      (event.periodEnd !== null && event.periodEnd >= sub.currentPeriodEnd);
    const periodStart = appliesPeriod ? event.periodStart : null;
    const periodEnd = appliesPeriod ? event.periodEnd : null;

    const status = event.status ?? sub.status;
    const updated = await tx.subscription.update({
      where: { tenantId },
      data: {
        plan,
        status,
        ...(status !== 'TRIALING' && { trialEndsAt: null }),
        ...(status === 'TRIALING' && periodEnd !== null && { trialEndsAt: periodEnd }),
        ...(event.subscriptionId !== null && { paddleSubscriptionId: event.subscriptionId }),
        ...(event.customerId !== null && { paddleCustomerId: event.customerId }),
        ...(event.priceId !== null && { paddlePriceId: event.priceId }),
        ...(periodStart !== null && { currentPeriodStart: periodStart }),
        ...(periodEnd !== null && { currentPeriodEnd: periodEnd }),
        ...(event.cancelAtPeriodEnd !== null && { cancelAtPeriodEnd: event.cancelAtPeriodEnd }),
        ...(ordersEvents && { lastPaddleEventAt: event.occurredAt }),
        // The purchase has arrived: from here on the plan is changed in place.
        ...(ordersEvents &&
          status !== 'CANCELED' && {
            pendingCheckoutTransactionId: null,
            pendingCheckoutPriceId: null,
            pendingCheckoutAt: null,
          }),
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

      const resolution = await resolveTenant(event);
      const { priceId } = event;
      if (resolution.status === 'link_rejected') {
        logger.error(
          { eventId, eventType, priceId, tenantId: null, correlationId, security: true },
          'paddle custom_data tenant claim has no valid signature; event not linked',
        );
        return resolution;
      }
      if (resolution.status === 'unlinked') {
        logger.error(
          { eventId, eventType, priceId, tenantId: null, correlationId },
          'paddle event could not be linked to a tenant (no match, or the customer id is shared by several); awaiting redelivery',
        );
        return resolution;
      }
      const { tenantId } = resolution;

      let result: PaddleIngestResult;
      try {
        result = await withTenantContext(tenantId, (tx) =>
          apply(tx, tenantId, event, correlationId),
        );
      } catch (err: unknown) {
        if (!(err instanceof UnknownPriceError)) throw err;
        logger.error(
          { eventId, eventType, priceId, tenantId, correlationId },
          'paddle price id is not mapped to a plan (check PADDLE_PRICE_*); awaiting redelivery',
        );
        return { status: 'unknown_price', tenantId };
      }
      logger.info({ eventType, tenantId, status: result.status, correlationId }, 'paddle event');
      return result;
    },
  };
}
