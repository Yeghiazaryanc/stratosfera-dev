import { formatMinorCurrency } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { servicePriceLabel } from '../format';

const LABELS = { free: 'Free', unset: 'Price to be set' };

describe('servicePriceLabel', () => {
  it('formats a SET price in the service currency', () => {
    expect(servicePriceLabel(1_200_000, 'SET', 'AMD', LABELS)).toBe(
      formatMinorCurrency(1_200_000, 'AMD'),
    );
  });

  it('never renders an UNSET price as an amount, even if a 0 is stored', () => {
    expect(servicePriceLabel(0, 'UNSET', 'AMD', LABELS)).toBe('Price to be set');
    expect(servicePriceLabel(null, 'UNSET', 'USD', LABELS)).toBe('Price to be set');
  });

  it('labels FREE services as free and treats a missing amount as unset', () => {
    expect(servicePriceLabel(0, 'FREE', 'AMD', LABELS)).toBe('Free');
    expect(servicePriceLabel(null, 'SET', 'AMD', LABELS)).toBe('Price to be set');
  });
});
