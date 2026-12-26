import { CheckoutResponseSchema } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { ApiError, type ClientErrorCode } from '@/lib/api-client';
import { en } from '@/lib/i18n/dictionaries/en';
import { hy } from '@/lib/i18n/dictionaries/hy';
import { describeTurnFailure } from '../turn-failure';

const failure = (code: ClientErrorCode) =>
  describeTurnFailure(new ApiError({ status: 400, code, message: 'x' }));

describe('describeTurnFailure', () => {
  it('offers Billing instead of Retry when a plan is needed', () => {
    expect(failure('SUBSCRIPTION_REQUIRED')).toEqual({ title: 'planRequired', action: 'billing' });
    for (const t of [en, hy]) {
      expect(t.sandbox.planRequired).not.toBe('');
      expect(t.sandbox.openBilling).not.toBe('');
    }
  });

  it('keeps Retry for everything else', () => {
    expect(failure('TOKEN_BUDGET_EXCEEDED')).toEqual({ title: 'budgetReached', action: 'retry' });
    expect(failure('RATE_LIMITED')).toEqual({ title: 'slowDown', action: 'retry' });
    expect(failure('AI_PROVIDER_ERROR')).toEqual({ title: 'aiFailed', action: 'retry' });
    expect(describeTurnFailure(new Error('x'))).toEqual({ title: 'aiFailed', action: 'retry' });
  });
});

describe('checkout response contract', () => {
  it('accepts only a server-created transaction, never the old price-based shape', () => {
    const customerEmail = 'owner@test.stratosfera.dev';
    expect(
      CheckoutResponseSchema.safeParse({ kind: 'checkout', transactionId: 'txn_1', customerEmail })
        .success,
    ).toBe(true);
    expect(
      CheckoutResponseSchema.safeParse({
        kind: 'checkout',
        priceId: 'pri_1',
        customData: { tenantId: crypto.randomUUID(), tenantSig: 's' },
        customerEmail,
      }).success,
    ).toBe(false);
  });
});
