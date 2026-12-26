import { resolveSubscriptionTenantByPaddle, withTenantContext } from '@stratosfera/db';
import type { Prisma, SubscriptionRow } from '@stratosfera/db';
import {
  AppError,
  type BillingMode,
  type BillingSummaryResponse,
  BillingSummaryResponseSchema,
  type CheckoutResponse,
  PLAN_TIER_LIST,
  type PaddleClientConfig,
  type PlanTier,
  type PortalResponse,
  type SubscriptionStatus,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { AuthContext } from '../auth/auth-context';
import { writeAudit } from '../shared/audit';
import { startOfUtcMonth } from '../shared/usage';
import {
  type BillingProvider,
  BillingProviderError,
  type LinkedSubscription,
  type PlanPriceMap,
} from './billing-provider';
import { evaluateAllowance, getMonthlyUsage, loadSubscription } from './quota.service';
import type { TenantLinkSigner } from './tenant-link';

export interface BillingServiceDeps {
  provider: BillingProvider;
  prices: PlanPriceMap;
  /** Public Paddle.js config (`null` in mock mode). */
  paddleClientConfig: PaddleClientConfig | null;
  tenantLink: TenantLinkSigner;
  logger: Logger;
  now: () => Date;
}

/** Statuses in which a linked Paddle subscription is changed in place (no new checkout). */
const IN_PLACE_STATUSES: readonly SubscriptionStatus[] = ['ACTIVE', 'PAST_DUE', 'TRIALING'];

function linkedOf(sub: SubscriptionRow): LinkedSubscription | null {
  if (
    sub.paddleSubscriptionId === null ||
    sub.paddleCustomerId === null ||
    sub.paddlePriceId === null
  ) {
    return null;
  }
  return {
    tenantId: sub.tenantId,
    subscriptionId: sub.paddleSubscriptionId,
    customerId: sub.paddleCustomerId,
    priceId: sub.paddlePriceId,
    currentPeriodStart: sub.currentPeriodStart,
    currentPeriodEnd: sub.currentPeriodEnd,
  };
}

function liveLinkOf(sub: SubscriptionRow): LinkedSubscription | null {
  return IN_PLACE_STATUSES.includes(sub.status) ? linkedOf(sub) : null;
}

/** Stable log field for alerting: a payment that never reached the subscription. */
export const PAYMENT_UNAPPLIED_ALERT = 'billing_payment_unapplied';
/** Paddle's webhook normally follows a payment within seconds. */
const PAYMENT_UNAPPLIED_AFTER_MS = 15 * 60 * 1000;

interface PendingCheckout {
  transactionId: string;
  priceId: string;
  createdAt: Date;
}

function pendingCheckoutOf(sub: SubscriptionRow): PendingCheckout | null {
  if (
    sub.pendingCheckoutTransactionId === null ||
    sub.pendingCheckoutPriceId === null ||
    sub.pendingCheckoutAt === null
  ) {
    return null;
  }
  return {
    transactionId: sub.pendingCheckoutTransactionId,
    priceId: sub.pendingCheckoutPriceId,
    createdAt: sub.pendingCheckoutAt,
  };
}

function nextUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

function providerFailure(err: unknown): never {
  if (err instanceof BillingProviderError) {
    throw new AppError('SERVICE_UNAVAILABLE', 'Billing provider is temporarily unavailable', {
      cause: err,
    });
  }
  throw err;
}

export function createBillingService(deps: BillingServiceDeps) {
  const { provider, logger } = deps;
  const mode: BillingMode = provider.mode;

  /** Billing summary inside the caller's tenant transaction. */
  async function summarize(
    tx: Prisma.TransactionClient,
    tenantId: string,
    now: Date,
  ): Promise<BillingSummaryResponse> {
    const sub = await loadSubscription(tx, tenantId, now);
    const usage = await getMonthlyUsage(tx, tenantId, now);
    const allowance = evaluateAllowance(sub, usage, now);
    return BillingSummaryResponseSchema.parse({
      plan: sub.plan,
      status: allowance.status,
      trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
      currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      aiPausedReason: allowance.reason,
      hasPaddleSubscription: liveLinkOf(sub) !== null,
      usage: {
        aiRepliesUsed: allowance.used,
        aiRepliesLimit: allowance.limit,
        voiceRepliesUsed: allowance.voiceUsed,
        voiceRepliesLimit: allowance.voiceLimit,
        periodStart: startOfUtcMonth(now).toISOString(),
        periodEnd: nextUtcMonth(now).toISOString(),
      },
      plans: PLAN_TIER_LIST,
      billingMode: mode,
      paddleClientConfig: deps.paddleClientConfig,
    });
  }

  function getSummary(tenantId: string): Promise<BillingSummaryResponse> {
    return withTenantContext(tenantId, (tx) => summarize(tx, tenantId, deps.now()));
  }

  /**
   * Makes sure no other purchase is possible before a new checkout is created.
   * Resolves to the open transaction to reuse, or `null` when a new one is safe.
   * Anything unclear throws: a wrong guess here charges the customer twice.
   */
  async function settleEarlierPurchase(
    tenantId: string,
    sub: SubscriptionRow,
    priceId: string,
    correlationId: string,
  ): Promise<string | null> {
    const pending = pendingCheckoutOf(sub);
    const readState = (transactionId: string) =>
      provider.checkoutState(transactionId, correlationId).catch(providerFailure);

    let state = pending === null ? 'gone' : await readState(pending.transactionId);
    if (state !== 'paid' && sub.paddleSubscriptionId !== null) {
      // Our `CANCELED` also covers `paused` in Paddle, which can resume and bill again.
      const ended = await provider
        .subscriptionEnded(sub.paddleSubscriptionId, correlationId)
        .catch(providerFailure);
      if (!ended) {
        throw new AppError(
          'CONFLICT',
          'This workspace already has a subscription that is paused or being updated. Please contact support to resume it.',
        );
      }
    }
    if (pending === null) return null;

    if (state === 'open') {
      if (pending.priceId === priceId) return pending.transactionId;
      // Another plan: the old checkout must be impossible to pay first.
      try {
        await provider.cancelCheckout(pending.transactionId, correlationId);
        state = 'gone';
      } catch (err: unknown) {
        if (!(err instanceof BillingProviderError)) throw err;
        state = await readState(pending.transactionId);
        if (state === 'open') providerFailure(err);
      }
    }
    if (state === 'paid') {
      if (deps.now().getTime() - pending.createdAt.getTime() > PAYMENT_UNAPPLIED_AFTER_MS) {
        logger.error(
          {
            alert: PAYMENT_UNAPPLIED_ALERT,
            tenantId,
            transactionId: pending.transactionId,
            correlationId,
          },
          'checkout is paid in paddle but the subscription was never activated',
        );
      }
      throw new AppError(
        'CONFLICT',
        'A payment for this workspace is already being processed. Your plan will update shortly.',
      );
    }
    return null;
  }

  /** Our transaction was never shown to anyone; canceling it is only tidying up. */
  async function discardCheckout(transactionId: string, correlationId: string): Promise<void> {
    try {
      await provider.cancelCheckout(transactionId, correlationId);
    } catch (err: unknown) {
      logger.warn(
        {
          transactionId,
          correlationId,
          err: err instanceof BillingProviderError ? err.toLog() : err,
        },
        'unused paddle transaction could not be canceled',
      );
    }
  }

  /**
   * Stores our transaction as the workspace's only checkout, unless a parallel
   * request or a webhook changed the row since `seen` was read.
   */
  function storeCheckout(
    tenantId: string,
    seen: SubscriptionRow,
    created: { transactionId: string; priceId: string },
  ): Promise<{ stored: true } | { stored: false; current: SubscriptionRow }> {
    return withTenantContext(tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM subscriptions WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
      const current = await tx.subscription.findUniqueOrThrow({ where: { tenantId } });
      if (
        liveLinkOf(current) !== null ||
        current.status !== seen.status ||
        current.paddleSubscriptionId !== seen.paddleSubscriptionId ||
        current.pendingCheckoutTransactionId !== seen.pendingCheckoutTransactionId
      ) {
        return { stored: false, current };
      }
      await tx.subscription.update({
        where: { tenantId },
        data: {
          pendingCheckoutTransactionId: created.transactionId,
          pendingCheckoutPriceId: created.priceId,
          pendingCheckoutAt: deps.now(),
        },
      });
      return { stored: true };
    });
  }

  return {
    summarize,
    getSummary,

    async checkout(
      auth: AuthContext,
      plan: PlanTier,
      correlationId: string,
    ): Promise<CheckoutResponse> {
      const { tenantId } = auth;
      const loaded = await withTenantContext(tenantId, async (tx) => {
        const sub = await loadSubscription(tx, tenantId, deps.now());
        const user = await tx.user.findUniqueOrThrow({
          where: { id: auth.userId },
          select: { email: true },
        });
        await writeAudit(tx, {
          tenantId,
          actorUserId: auth.userId,
          action: 'billing.checkout.requested',
          resourceType: 'subscription',
          resourceId: sub.id,
          metadata: { plan, fromPlan: sub.plan, mode },
          correlationId,
        });
        return { sub, email: user.email };
      });

      const priceId = deps.prices[plan];
      const live = liveLinkOf(loaded.sub);
      if (live !== null) {
        // Existing subscription: change it in place (prorated) — never a 2nd subscription.
        if (loaded.sub.plan !== plan) {
          await provider.changePlan(live, priceId, correlationId).catch(providerFailure);
        }
        return { kind: 'updated', billing: await getSummary(tenantId) };
      }

      // One payable transaction per workspace: every tab opens the same one.
      const overlay = (transactionId: string): CheckoutResponse => ({
        kind: 'checkout',
        transactionId,
        customerEmail: loaded.email,
      });
      const reusable = await settleEarlierPurchase(tenantId, loaded.sub, priceId, correlationId);
      if (reusable !== null) return overlay(reusable);

      const customData = deps.tenantLink.sign(tenantId);
      const outcome = await provider
        .checkout({ tenantId, correlationId, priceId, customData })
        .catch(providerFailure);
      if (outcome.kind === 'applied') {
        return { kind: 'updated', billing: await getSummary(tenantId) };
      }

      const { transactionId } = outcome;
      let result: Awaited<ReturnType<typeof storeCheckout>>;
      try {
        result = await storeCheckout(tenantId, loaded.sub, { transactionId, priceId });
      } catch (err: unknown) {
        await discardCheckout(transactionId, correlationId);
        throw err;
      }
      if (result.stored) return overlay(transactionId);

      await discardCheckout(transactionId, correlationId);
      const { current } = result;
      if (liveLinkOf(current) !== null && current.plan === plan) {
        return { kind: 'updated', billing: await getSummary(tenantId) };
      }
      const winner = pendingCheckoutOf(current);
      if (liveLinkOf(current) === null && winner?.priceId === priceId) {
        return overlay(winner.transactionId);
      }
      throw new AppError(
        'CONFLICT',
        'Your subscription was changed in another tab. Please check your plan and try again.',
      );
    },

    async portal(auth: AuthContext, correlationId: string): Promise<PortalResponse> {
      const { tenantId } = auth;
      const sub = await withTenantContext(tenantId, async (tx) => {
        const row = await loadSubscription(tx, tenantId, deps.now());
        await writeAudit(tx, {
          tenantId,
          actorUserId: auth.userId,
          action: 'billing.portal.opened',
          resourceType: 'subscription',
          resourceId: row.id,
          metadata: { mode },
          correlationId,
        });
        return row;
      });
      const linked = linkedOf(sub);
      if (linked === null) {
        throw new AppError('CONFLICT', 'There is no paid subscription to manage yet');
      }
      // A Paddle portal session covers the whole customer, and Paddle reuses a
      // customer by checkout email. Only its single holder may open it. The
      // resolver sees every tenant; a plain query here would be limited by RLS.
      const holder = await resolveSubscriptionTenantByPaddle(null, linked.customerId);
      if (holder !== tenantId) {
        logger.warn(
          { tenantId, correlationId, security: true },
          'billing portal refused: paddle customer is shared by several workspaces',
        );
        throw new AppError(
          'CONFLICT',
          'The billing portal is unavailable because this billing account is shared by several workspaces',
        );
      }
      return { url: await provider.portalUrl(linked, correlationId).catch(providerFailure) };
    },

    async cancel(auth: AuthContext, correlationId: string): Promise<BillingSummaryResponse> {
      const { tenantId } = auth;
      const sub = await withTenantContext(tenantId, (tx) =>
        loadSubscription(tx, tenantId, deps.now()),
      );
      const live = liveLinkOf(sub);
      if (live === null) {
        throw new AppError('CONFLICT', 'There is no active paid subscription to cancel');
      }
      await provider.cancelAtPeriodEnd(live, correlationId).catch(providerFailure);
      // Reflect the scheduled cancellation immediately; the webhook confirms it.
      await withTenantContext(tenantId, async (tx) => {
        await tx.subscription.update({ where: { tenantId }, data: { cancelAtPeriodEnd: true } });
        await writeAudit(tx, {
          tenantId,
          actorUserId: auth.userId,
          action: 'billing.subscription.cancel_scheduled',
          resourceType: 'subscription',
          resourceId: sub.id,
          metadata: { plan: sub.plan, mode },
          correlationId,
        });
      });
      logger.info({ tenantId, correlationId }, 'subscription cancel scheduled');
      return getSummary(tenantId);
    },
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
