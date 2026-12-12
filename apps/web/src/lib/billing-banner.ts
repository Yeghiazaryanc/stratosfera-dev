import {
  type AiPauseReason,
  QUOTA_WARNING_RATIO,
  type SubscriptionStatus,
  TRIAL_EXPIRING_SOON_DAYS,
} from '@stratosfera/shared';

export type BillingBannerState =
  | { kind: 'trialEnded' | 'pastDue' | 'canceled' | 'quota100'; tone: 'danger' }
  | { kind: 'quota80'; tone: 'warning'; pct: number }
  | { kind: 'trialEnding'; tone: 'warning'; days: number };

export interface BillingBannerInput {
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  aiPausedReason: AiPauseReason | null;
  used: number;
  limit: number;
  /** Server time of the summary (deterministic: no `Date.now()` during render). */
  now: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Which compact dashboard banner to show (most urgent first), or `null`.
 * Paused AI (inactive subscription / exhausted quota) wins over warnings.
 */
export function billingBannerState(input: BillingBannerInput): BillingBannerState | null {
  switch (input.status) {
    case 'EXPIRED':
      return { kind: 'trialEnded', tone: 'danger' };
    case 'PAST_DUE':
      return { kind: 'pastDue', tone: 'danger' };
    case 'CANCELED':
      return { kind: 'canceled', tone: 'danger' };
    case 'TRIALING':
    case 'ACTIVE':
      break;
  }
  if (input.aiPausedReason === 'quota_exceeded') return { kind: 'quota100', tone: 'danger' };
  if (input.limit > 0 && input.used / input.limit >= QUOTA_WARNING_RATIO) {
    return {
      kind: 'quota80',
      tone: 'warning',
      pct: Math.min(99, Math.floor((input.used / input.limit) * 100)),
    };
  }
  if (input.status === 'TRIALING' && input.trialEndsAt !== null) {
    const days = Math.max(
      0,
      Math.ceil((Date.parse(input.trialEndsAt) - Date.parse(input.now)) / DAY_MS),
    );
    if (days <= TRIAL_EXPIRING_SOON_DAYS) return { kind: 'trialEnding', tone: 'warning', days };
  }
  return null;
}
