import type { BillingMode, PaddleTenantLink, PlanTier } from '@stratosfera/shared';

/** Paddle price id per plan (env `PADDLE_PRICE_*`; deterministic ids in mock mode). */
export type PlanPriceMap = Readonly<Record<PlanTier, string>>;

export const MOCK_PRICE_IDS: PlanPriceMap = {
  STARTER: 'pri_mock_starter',
  PRO: 'pri_mock_pro',
  BUSINESS_VIP: 'pri_mock_business_vip',
};

export function planForPrice(prices: PlanPriceMap, priceId: string): PlanTier | null {
  for (const [plan, id] of Object.entries(prices) as [PlanTier, string][]) {
    if (id === priceId) return plan;
  }
  return null;
}

/** The linked Paddle subscription as stored in `subscriptions`. */
export interface LinkedSubscription {
  tenantId: string;
  subscriptionId: string;
  customerId: string;
  priceId: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
}

export interface CheckoutInput {
  tenantId: string;
  correlationId: string;
  priceId: string;
  customData: PaddleTenantLink;
}

/**
 * `overlay` → the browser opens Paddle.js for this transaction;
 * `applied` → the provider already switched the plan (mock mode).
 */
export type CheckoutOutcome = { kind: 'overlay'; transactionId: string } | { kind: 'applied' };

/**
 * `open`: can still be paid or canceled. `paid`: paid, or in any state we do not
 * know, so no other checkout may be created. `gone`: canceled or not found.
 */
export type CheckoutState = 'open' | 'paid' | 'gone';

/**
 * Pluggable billing backend. Calls run strictly OUTSIDE any DB transaction;
 * subscription state changes always arrive through the signed webhook path.
 */
export interface BillingProvider {
  readonly mode: BillingMode;
  checkout(input: CheckoutInput): Promise<CheckoutOutcome>;
  checkoutState(transactionId: string, correlationId: string): Promise<CheckoutState>;
  /** Rejects when the provider did not confirm it: read `checkoutState` again. */
  cancelCheckout(transactionId: string, correlationId: string): Promise<void>;
  /** `false` while the subscription can still bill or resume (e.g. it is paused). */
  subscriptionEnded(subscriptionId: string, correlationId: string): Promise<boolean>;
  /** Prorated, immediate price change of an existing subscription. */
  changePlan(sub: LinkedSubscription, priceId: string, correlationId: string): Promise<void>;
  cancelAtPeriodEnd(sub: LinkedSubscription, correlationId: string): Promise<void>;
  /** Customer portal URL; `null` when there is no external portal (mock). */
  portalUrl(sub: LinkedSubscription, correlationId: string): Promise<string | null>;
}

export type BillingProviderErrorKind =
  'timeout' | 'network' | 'rejected' | 'upstream' | 'invalid_response';

/** Typed provider failure; the message never contains tokens or customer data. */
export class BillingProviderError extends Error {
  readonly kind: BillingProviderErrorKind;
  readonly httpStatus: number | null;

  constructor(kind: BillingProviderErrorKind, httpStatus: number | null, options?: ErrorOptions) {
    super(
      `Billing provider request failed (${kind}${httpStatus === null ? '' : ` ${String(httpStatus)}`})`,
      options,
    );
    this.name = 'BillingProviderError';
    this.kind = kind;
    this.httpStatus = httpStatus;
  }

  toLog(): { kind: BillingProviderErrorKind; httpStatus: number | null } {
    return { kind: this.kind, httpStatus: this.httpStatus };
  }
}
