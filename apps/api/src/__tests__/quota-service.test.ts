import { PLAN_TIERS, type PlanTier, type SubscriptionStatus } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import {
  alertLevelFor,
  effectiveStatus,
  evaluateAllowance,
} from '../modules/billing/quota.service';

const NOW = new Date('2026-12-12T10:00:00.000Z');
const LATER = new Date('2026-12-15T10:00:00.000Z');
const EARLIER = new Date('2026-12-10T10:00:00.000Z');

function sub(
  plan: PlanTier,
  status: SubscriptionStatus = 'ACTIVE',
  trialEndsAt: Date | null = null,
) {
  return { plan, status, trialEndsAt };
}

describe('quota service — plan limits', () => {
  it.each([
    ['STARTER', 1_500],
    ['PRO', 4_000],
    ['BUSINESS_VIP', 15_000],
  ] as const)('%s allows replies below %i and pauses at the limit', (plan, limit) => {
    expect(PLAN_TIERS[plan].aiRepliesPerMonth).toBe(limit);
    const below = evaluateAllowance(sub(plan), { aiReplies: limit - 1, voiceReplies: 0 }, NOW);
    expect(below).toMatchObject({ allowed: true, reason: null, used: limit - 1, limit });
    const at = evaluateAllowance(sub(plan), { aiReplies: limit, voiceReplies: 0 }, NOW);
    expect(at).toMatchObject({ allowed: false, reason: 'quota_exceeded', alert: '100' });
    expect(at.voiceAllowed).toBe(false);
  });

  it('reports the UTC calendar month as the metering period', () => {
    const late = new Date('2026-12-31T23:59:59.000Z');
    expect(evaluateAllowance(sub('PRO'), { aiReplies: 0, voiceReplies: 0 }, late).period).toBe(
      '2026-12',
    );
    const jan = new Date('2027-01-01T00:00:00.000Z');
    expect(evaluateAllowance(sub('PRO'), { aiReplies: 0, voiceReplies: 0 }, jan).period).toBe(
      '2027-01',
    );
  });
});

describe('quota service — VIP voice metering', () => {
  it('VIP generates live voice replies until the 500 cap', () => {
    expect(PLAN_TIERS.BUSINESS_VIP.voiceRepliesPerMonth).toBe(500);
    const under = evaluateAllowance(sub('BUSINESS_VIP'), { aiReplies: 10, voiceReplies: 499 }, NOW);
    expect(under).toMatchObject({ voiceAllowed: true, voiceUsed: 499, voiceLimit: 500 });
    const capped = evaluateAllowance(
      sub('BUSINESS_VIP'),
      { aiReplies: 10, voiceReplies: 500 },
      NOW,
    );
    // Text replies continue; only voice stops.
    expect(capped).toMatchObject({ allowed: true, voiceAllowed: false });
  });

  it.each(['STARTER', 'PRO'] as const)('%s never sends live voice replies', (plan) => {
    const allowance = evaluateAllowance(sub(plan), { aiReplies: 0, voiceReplies: 0 }, NOW);
    expect(allowance).toMatchObject({ allowed: true, voiceAllowed: false, voiceLimit: 0 });
  });
});

describe('quota service — subscription status', () => {
  it('a running trial is entitled; an elapsed trial is EXPIRED and paused', () => {
    const running = evaluateAllowance(
      sub('PRO', 'TRIALING', LATER),
      { aiReplies: 0, voiceReplies: 0 },
      NOW,
    );
    expect(running).toMatchObject({ allowed: true, status: 'TRIALING' });
    const expired = evaluateAllowance(
      sub('PRO', 'TRIALING', EARLIER),
      { aiReplies: 0, voiceReplies: 0 },
      NOW,
    );
    expect(expired).toMatchObject({
      allowed: false,
      status: 'EXPIRED',
      reason: 'subscription_inactive',
    });
    expect(effectiveStatus({ status: 'TRIALING', trialEndsAt: NOW }, NOW)).toBe('EXPIRED');
  });

  it.each(['PAST_DUE', 'CANCELED', 'EXPIRED'] as const)('%s pauses AI replies', (status) => {
    const allowance = evaluateAllowance(
      sub('BUSINESS_VIP', status),
      { aiReplies: 0, voiceReplies: 0 },
      NOW,
    );
    expect(allowance).toMatchObject({
      allowed: false,
      reason: 'subscription_inactive',
      voiceAllowed: false,
    });
  });
});

describe('quota service — alert thresholds', () => {
  it('fires 80 % at ceil(0.8 × limit) and 100 % at the limit', () => {
    expect(alertLevelFor(1_199, 1_500)).toBeNull();
    expect(alertLevelFor(1_200, 1_500)).toBe('80');
    expect(alertLevelFor(1_499, 1_500)).toBe('80');
    expect(alertLevelFor(1_500, 1_500)).toBe('100');
    expect(alertLevelFor(3_200, 4_000)).toBe('80');
    expect(alertLevelFor(0, 0)).toBeNull();
  });

  it('exposes the alert level on the allowance', () => {
    expect(
      evaluateAllowance(sub('STARTER'), { aiReplies: 1_200, voiceReplies: 0 }, NOW),
    ).toMatchObject({ allowed: true, alert: '80' });
    expect(
      evaluateAllowance(sub('STARTER'), { aiReplies: 10, voiceReplies: 0 }, NOW).alert,
    ).toBeNull();
  });
});
