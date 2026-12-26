import { z } from 'zod';
import { PLAN_TIERS, PlanTierSchema, type PlanTier, TRIAL_DAYS } from './plans';

/** Subscription lifecycle (mirrors the `SubscriptionStatus` DB enum). */
export const SUBSCRIPTION_STATUSES = [
  'TRIALING',
  'ACTIVE',
  'PAST_DUE',
  'CANCELED',
  'EXPIRED',
] as const;
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const BILLING_MODES = ['paddle', 'mock'] as const;
export const BillingModeSchema = z.enum(BILLING_MODES);
export type BillingMode = z.infer<typeof BillingModeSchema>;

export const PADDLE_ENVIRONMENTS = ['sandbox', 'production'] as const;
export const PaddleEnvironmentSchema = z.enum(PADDLE_ENVIRONMENTS);
export type PaddleEnvironment = z.infer<typeof PaddleEnvironmentSchema>;

/** AI auto-replies pause for one of these reasons (humans keep full Inbox access). */
export const AI_PAUSE_REASONS = ['quota_exceeded', 'subscription_inactive'] as const;
export const AiPauseReasonSchema = z.enum(AI_PAUSE_REASONS);
export type AiPauseReason = z.infer<typeof AiPauseReasonSchema>;

/** Usage share at which managers get the one-per-month "80%" email + banner. */
export const QUOTA_WARNING_RATIO = 0.8;
/** The dashboard banner warns this many days before the trial ends. */
export const TRIAL_EXPIRING_SOON_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** End of a free trial that starts at `start` (`TRIAL_DAYS` later). */
export function computeTrialEndsAt(start: Date): Date {
  return new Date(start.getTime() + TRIAL_DAYS * DAY_MS);
}

/** Metering period key: the UTC calendar month as `YYYY-MM`. */
export function usagePeriodKey(now: Date): string {
  return `${String(now.getUTCFullYear())}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Monthly voice reply allowance of a plan (0 → voice replies are a VIP feature). */
export function voiceRepliesLimitOf(plan: PlanTier): number {
  return PLAN_TIERS[plan].voiceRepliesPerMonth;
}

const Count = z.number().int().min(0);
const IsoDate = z.iso.datetime({ offset: true });

export const BillingUsageSchema = z.object({
  aiRepliesUsed: Count,
  aiRepliesLimit: Count,
  voiceRepliesUsed: Count,
  voiceRepliesLimit: Count,
  /** UTC calendar month being metered. */
  periodStart: IsoDate,
  periodEnd: IsoDate,
});
export type BillingUsage = z.infer<typeof BillingUsageSchema>;

export const BillingPlanSchema = z.object({
  id: PlanTierSchema,
  priceUsd: Count,
  aiRepliesPerMonth: Count,
  voiceRepliesPerMonth: Count,
  speechToTextIncluded: z.boolean(),
  calendars: Count.nullable(),
  channels: z.array(z.enum(['INSTAGRAM', 'WHATSAPP'])),
  highlighted: z.boolean(),
});

/** Public Paddle.js config — never the API key or the webhook secret. */
export const PaddleClientConfigSchema = z.object({
  environment: PaddleEnvironmentSchema,
  clientToken: z.string().min(1),
  priceIds: z.object({ STARTER: z.string(), PRO: z.string(), BUSINESS_VIP: z.string() }),
});
export type PaddleClientConfig = z.infer<typeof PaddleClientConfigSchema>;

export const BillingSummaryResponseSchema = z.object({
  plan: PlanTierSchema,
  /** Effective status: an elapsed trial is reported as `EXPIRED`. */
  status: SubscriptionStatusSchema,
  trialEndsAt: IsoDate.nullable(),
  currentPeriodEnd: IsoDate.nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** `null` → AI auto-replies are running. */
  aiPausedReason: AiPauseReasonSchema.nullable(),
  /** True once a Paddle subscription is linked (portal / in-place plan change). */
  hasPaddleSubscription: z.boolean(),
  usage: BillingUsageSchema,
  plans: z.array(BillingPlanSchema),
  billingMode: BillingModeSchema,
  paddleClientConfig: PaddleClientConfigSchema.nullable(),
});
export type BillingSummaryResponse = z.infer<typeof BillingSummaryResponseSchema>;

export const CheckoutRequestSchema = z.object({ plan: PlanTierSchema });
export type CheckoutRequest = z.infer<typeof CheckoutRequestSchema>;

/** Signed tenant link carried in Paddle `custom_data` (verified by the webhook). */
export const PaddleTenantLinkSchema = z.object({
  tenantId: z.uuid(),
  tenantSig: z.string().regex(/^[a-f0-9]{64}$/u),
});
export type PaddleTenantLink = z.infer<typeof PaddleTenantLinkSchema>;

export const CheckoutResponseSchema = z.discriminatedUnion('kind', [
  /**
   * Open the Paddle.js overlay for this server-created transaction. Never open it
   * from a price id: every overlay would then be a separate purchase.
   */
  z.object({
    kind: z.literal('checkout'),
    transactionId: z.string().min(1),
    customerEmail: z.email(),
  }),
  /** The plan was changed server-side (existing Paddle subscription or mock mode). */
  z.object({ kind: z.literal('updated'), billing: BillingSummaryResponseSchema }),
]);
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;

export const PortalResponseSchema = z.object({
  /** Paddle customer portal URL; `null` in mock mode (nothing external to manage). */
  url: z.url().nullable(),
});
export type PortalResponse = z.infer<typeof PortalResponseSchema>;

export const CancelResponseSchema = z.object({ billing: BillingSummaryResponseSchema });
export type CancelResponse = z.infer<typeof CancelResponseSchema>;

// ---------------------------------------------------------------------------
// Paddle Billing v2 webhook payloads (validated after signature verification)
// ---------------------------------------------------------------------------

/** Event types that mutate a subscription; every other type is recorded and ignored. */
export const PADDLE_HANDLED_EVENTS = [
  'subscription.created',
  'subscription.updated',
  'subscription.activated',
  'subscription.trialing',
  'subscription.past_due',
  'subscription.paused',
  'subscription.resumed',
  'subscription.canceled',
  'transaction.completed',
] as const;
export const PaddleHandledEventSchema = z.enum(PADDLE_HANDLED_EVENTS);
export type PaddleHandledEvent = z.infer<typeof PaddleHandledEventSchema>;

const PaddleId = z.string().min(1).max(100);
const PaddleCustomData = z.record(z.string(), z.unknown()).nullable().optional();
const PaddlePeriod = z.object({ starts_at: IsoDate, ends_at: IsoDate }).nullable().optional();
const PaddleItems = z.array(z.object({ price: z.object({ id: PaddleId }) }));

export const PaddleEventEnvelopeSchema = z.object({
  event_id: PaddleId,
  event_type: z.string().min(1).max(100),
  occurred_at: IsoDate,
  data: z.unknown(),
});
export type PaddleEventEnvelope = z.infer<typeof PaddleEventEnvelopeSchema>;

export const PADDLE_SUBSCRIPTION_STATUSES = [
  'active',
  'canceled',
  'past_due',
  'paused',
  'trialing',
] as const;

export const PaddleSubscriptionDataSchema = z.object({
  id: PaddleId,
  status: z.enum(PADDLE_SUBSCRIPTION_STATUSES),
  customer_id: PaddleId,
  items: PaddleItems.min(1),
  current_billing_period: PaddlePeriod,
  scheduled_change: z
    .object({ action: z.enum(['cancel', 'pause', 'resume']), effective_at: IsoDate })
    .nullable()
    .optional(),
  custom_data: PaddleCustomData,
});
export type PaddleSubscriptionData = z.infer<typeof PaddleSubscriptionDataSchema>;

export const PaddleTransactionDataSchema = z.object({
  id: PaddleId,
  subscription_id: PaddleId.nullable().optional(),
  customer_id: PaddleId.nullable().optional(),
  billing_period: PaddlePeriod,
  items: PaddleItems.optional(),
  custom_data: PaddleCustomData,
});
export type PaddleTransactionData = z.infer<typeof PaddleTransactionDataSchema>;
