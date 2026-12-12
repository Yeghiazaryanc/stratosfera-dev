import { describe, expect, it } from 'vitest';
import { type BillingBannerInput, billingBannerState } from '../billing-banner';
import { en } from '../i18n/dictionaries/en';
import { hy } from '../i18n/dictionaries/hy';

const NOW = '2026-12-12T10:00:00.000Z';
const base: BillingBannerInput = {
  status: 'ACTIVE',
  trialEndsAt: null,
  aiPausedReason: null,
  used: 10,
  limit: 1_500,
  now: NOW,
};

describe('billingBannerState', () => {
  it('shows nothing for a healthy active plan or a long trial', () => {
    expect(billingBannerState(base)).toBeNull();
    expect(
      billingBannerState({ ...base, status: 'TRIALING', trialEndsAt: '2026-12-19T10:00:00.000Z' }),
    ).toBeNull();
  });

  it('warns when the trial ends within 3 days (today / tomorrow / n days)', () => {
    const at = (iso: string) =>
      billingBannerState({ ...base, status: 'TRIALING', trialEndsAt: iso });
    expect(at('2026-12-15T10:00:00.000Z')).toEqual({
      kind: 'trialEnding',
      tone: 'warning',
      days: 3,
    });
    expect(at('2026-12-13T09:00:00.000Z')).toMatchObject({ days: 1 });
    expect(at('2026-12-12T11:00:00.000Z')).toMatchObject({ days: 1 });
    expect(at('2026-12-12T10:00:00.000Z')).toMatchObject({ days: 0 });
  });

  it('warns at 80 % and blocks at 100 % of the AI reply quota', () => {
    expect(billingBannerState({ ...base, used: 1_200 })).toEqual({
      kind: 'quota80',
      tone: 'warning',
      pct: 80,
    });
    expect(billingBannerState({ ...base, used: 1_499 })).toMatchObject({ pct: 99 });
    expect(billingBannerState({ ...base, used: 1_500, aiPausedReason: 'quota_exceeded' })).toEqual({
      kind: 'quota100',
      tone: 'danger',
    });
  });

  it('inactive subscriptions win over quota warnings', () => {
    expect(billingBannerState({ ...base, status: 'EXPIRED', used: 1_400 })).toMatchObject({
      kind: 'trialEnded',
    });
    expect(billingBannerState({ ...base, status: 'PAST_DUE' })).toMatchObject({ kind: 'pastDue' });
    expect(billingBannerState({ ...base, status: 'CANCELED' })).toMatchObject({ kind: 'canceled' });
  });
});

describe('Feedback & Ideas copy', () => {
  it('uses the exact client prompt in EN and HY', () => {
    expect(en.feedback.prompt).toBe(
      'What do you like, what issues have you noticed, or what would you like us to add?',
    );
    expect(hy.feedback.prompt).toBe(
      'Ի՞նչն է Ձեզ դուր եկել, ի՞նչ խնդիր եք նկատել և ի՞նչ կուզեիք ավելացնել',
    );
    expect(en.nav.feedback).toBe('Feedback & Ideas');
    expect(hy.nav.feedback).toBe('Կարծիք և Առաջարկներ');
  });
});
