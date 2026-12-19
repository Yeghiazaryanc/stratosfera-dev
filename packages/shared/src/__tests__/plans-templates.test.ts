import { describe, expect, it } from 'vitest';
import { AI_LANGUAGE_LABELS, AiLanguageSchema, SUPPORTED_AI_LANGUAGES } from '../common';
import { SUPPORTED_CURRENCIES, formatMinorCurrency, starterPriceMinor } from '../currency';
import { PLAN_TIERS, PLAN_TIER_IDS, PLAN_TIER_LIST, TRIAL_DAYS, TRIAL_PLAN_TIER } from '../plans';

describe('PLAN_TIERS', () => {
  it('matches the canonical pricing and limits', () => {
    expect(PLAN_TIERS.STARTER).toMatchObject({
      priceUsd: 79,
      aiRepliesPerMonth: 1_500,
      voiceRepliesPerMonth: 0,
    });
    expect(PLAN_TIERS.PRO).toMatchObject({
      priceUsd: 99,
      aiRepliesPerMonth: 4_000,
      voiceRepliesPerMonth: 0,
    });
    expect(PLAN_TIERS.BUSINESS_VIP).toMatchObject({
      priceUsd: 149,
      aiRepliesPerMonth: 15_000,
      voiceRepliesPerMonth: 500,
      calendars: null,
    });
    expect(TRIAL_DAYS).toBe(7);
  });

  it('is keyed consistently, ordered by price, and highlights exactly one tier', () => {
    for (const id of PLAN_TIER_IDS) expect(PLAN_TIERS[id].id).toBe(id);
    const prices = PLAN_TIER_LIST.map((p) => p.priceUsd);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(PLAN_TIER_LIST.filter((p) => p.highlighted).map((p) => p.id)).toEqual(['PRO']);
    expect(PLAN_TIER_IDS).toContain(TRIAL_PLAN_TIER);
  });

  it('only includes WhatsApp from Pro upward', () => {
    expect(PLAN_TIERS.STARTER.channels).toEqual(['INSTAGRAM']);
    expect(PLAN_TIERS.PRO.channels).toContain('WHATSAPP');
    expect(PLAN_TIERS.BUSINESS_VIP.channels).toContain('WHATSAPP');
  });
});

describe('SUPPORTED_AI_LANGUAGES', () => {
  it('lists the 9 languages in the agreed order', () => {
    expect(SUPPORTED_AI_LANGUAGES).toEqual(['en', 'fr', 'hy', 'de', 'es', 'it', 'pt', 'ar', 'ru']);
    expect(Object.keys(AI_LANGUAGE_LABELS)).toEqual([...SUPPORTED_AI_LANGUAGES]);
  });

  it('keeps legacy stored language sets valid', () => {
    for (const legacy of [['hy', 'ru', 'en'], ['hy'], ['ru', 'en']]) {
      expect(AiLanguageSchema.array().parse(legacy)).toEqual(legacy);
    }
  });

  it('labels Arabic with logical-order Unicode and mentions dialects', () => {
    const label = AI_LANGUAGE_LABELS.ar;
    expect(label).toContain('\u0627\u0644\u0639\u0631\u0628\u064a\u0629');
    expect(label).toContain('regional dialects');
  });
});

describe('starterPriceMinor', () => {
  it('returns AMD prices unchanged', () => {
    expect(starterPriceMinor(12_000, 'AMD')).toBe(12_000);
    expect(starterPriceMinor(0, 'AMD')).toBe(0);
  });

  it.each([
    [12_000, 'USD', 3_000, '30.00 USD'],
    [12_000, 'EUR', 3_000, '30.00 EUR'],
    [12_000, 'RUB', 270_000, '2,700.00 RUB'],
    [180_000, 'USD', 46_000, '460.00 USD'],
    [180_000, 'EUR', 43_000, '430.00 EUR'],
    [180_000, 'RUB', 4_000_000, '40,000.00 RUB'],
    [3_000, 'USD', 800, '8.00 USD'],
    [3_000, 'RUB', 65_000, '650.00 RUB'],
  ] as const)('%i AMD → %s %i minor (%s)', (amd, currency, minor, formatted) => {
    expect(starterPriceMinor(amd, currency)).toBe(minor);
    expect(formatMinorCurrency(minor, currency)).toBe(formatted);
  });

  it('keeps free services free and never rounds a paid service to zero', () => {
    for (const currency of SUPPORTED_CURRENCIES) {
      expect(starterPriceMinor(0, currency)).toBe(0);
      expect(starterPriceMinor(100, currency)).toBeGreaterThan(0);
    }
    expect(starterPriceMinor(100, 'USD')).toBe(100);
  });

  it('rejects invalid amounts', () => {
    expect(() => starterPriceMinor(-1, 'USD')).toThrow(RangeError);
    expect(() => starterPriceMinor(1.5, 'USD')).toThrow(RangeError);
  });
});
