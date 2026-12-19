import { describe, expect, it } from 'vitest';
import { BusinessHoursSchema } from '../business-hours';
import { AI_LANGUAGE_LABELS, AiLanguageSchema, SUPPORTED_AI_LANGUAGES } from '../common';
import {
  CURRENCY_DECIMALS,
  SUPPORTED_CURRENCIES,
  formatMinorCurrency,
  starterPriceMinor,
} from '../currency';
import { PLAN_TIERS, PLAN_TIER_IDS, PLAN_TIER_LIST, TRIAL_DAYS, TRIAL_PLAN_TIER } from '../plans';
import {
  AUTO_SERVICE_QUALIFICATION_RULE,
  INDUSTRY_TEMPLATES,
  INDUSTRY_TEMPLATE_LIST,
  INDUSTRY_TEMPLATE_SLUGS,
  IndustryTemplateSpecSchema,
  buildTemplateInstructions,
  getIndustryTemplate,
  renderTemplateFaqChunks,
  templateFaqTitle,
} from '../templates';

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

describe('INDUSTRY_TEMPLATES', () => {
  it('defines exactly the 7 verticals', () => {
    expect(Object.keys(INDUSTRY_TEMPLATES).sort()).toEqual([...INDUSTRY_TEMPLATE_SLUGS].sort());
    expect(INDUSTRY_TEMPLATE_LIST).toHaveLength(7);
  });

  it('auto-service-detailing enforces the 4-question qualification flow', () => {
    const template = IndustryTemplateSpecSchema.parse(INDUSTRY_TEMPLATES['auto-service-detailing']);
    expect(template.aiConfig.bookingMode).toBe('HOURLY');
    expect(template.aiConfig.visionEnabled).toBe(true);
    expect(template.services.map((s) => s.name.en)).toEqual(
      expect.arrayContaining(['Full detailing', 'Ceramic coating', 'Brake inspection']),
    );
    const prompt = buildTemplateInstructions(template, 'hy');
    expect(prompt).toContain(AUTO_SERVICE_QUALIFICATION_RULE);
    for (const item of [
      'make, model and year',
      'մակնիշ / մոդել / տարեթիվ',
      'sedan, SUV, crossover, pickup',
      'send a photo',
      'drop-off or wait on site',
      'թողնելու է մեքենան, թե սպասելու է տեղում',
    ]) {
      expect(prompt).toContain(item);
    }
    expect(template.aiConfig.instructions.length).toBeLessThanOrEqual(3000);
    const topics = template.faq.map((f) => f.en.q.toLowerCase()).join(' ');
    for (const word of ['drop off', 'warranty', 'pay', 'located']) expect(topics).toContain(word);
  });

  it.each(INDUSTRY_TEMPLATE_SLUGS)('%s is schema-valid and self-consistent', (slug) => {
    const template = IndustryTemplateSpecSchema.parse(INDUSTRY_TEMPLATES[slug]);
    expect(template.slug).toBe(slug);
    expect(BusinessHoursSchema.safeParse(template.aiConfig.businessHours).success).toBe(true);
    for (const locale of ['en', 'hy'] as const) {
      const names = template.services.map((s) => s.name[locale].toLowerCase());
      expect(new Set(names).size).toBe(names.length);
    }
    const chunks = renderTemplateFaqChunks(template);
    expect(chunks).toHaveLength(template.faq.length);
    for (const chunk of chunks) {
      expect(chunk).toMatch(/Հ: /);
      expect(chunk).toMatch(/Q: /);
      expect(chunk).toMatch(/В: /);
    }
    expect(templateFaqTitle(template)).toContain(template.name.en);
    expect(buildTemplateInstructions(template, 'hy')).toContain(template.aiConfig.greeting.hy);
  });

  it('resolves slugs safely', () => {
    expect(getIndustryTemplate('dental-clinic')?.slug).toBe('dental-clinic');
    expect(getIndustryTemplate('nope')).toBeNull();
    expect(getIndustryTemplate('__proto__')).toBeNull();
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

  it('produces whole major units for every template service in every currency', () => {
    for (const template of INDUSTRY_TEMPLATE_LIST) {
      for (const service of template.services) {
        for (const currency of SUPPORTED_CURRENCIES) {
          const minor = starterPriceMinor(service.priceAmd, currency);
          expect(Number.isSafeInteger(minor)).toBe(true);
          expect(minor % 10 ** CURRENCY_DECIMALS[currency]).toBe(0);
        }
      }
    }
  });

  it('rejects invalid amounts', () => {
    expect(() => starterPriceMinor(-1, 'USD')).toThrow(RangeError);
    expect(() => starterPriceMinor(1.5, 'USD')).toThrow(RangeError);
  });
});

describe('industry template workflows', () => {
  const rules = (slug: (typeof INDUSTRY_TEMPLATE_SLUGS)[number]) =>
    INDUSTRY_TEMPLATES[slug].aiConfig.instructions;

  it.each([
    ['dental-clinic', ['ACUTE PAIN / EMERGENCY', 'skip any upsell', 'earliest available slot', 'Insurance: <provider>, Policy: <number>', 'NO DIAGNOSIS', 'lab results']],
    ['beauty-salon', ['PREPARATION & CONTRAINDICATIONS', 'allergies', 'qualifying question', 'SPECIALIST ROUTING']],
    ['hotel-resort', ['MANDATORY 3-POINT QUALIFICATION', 'check-in date', 'check-out date', 'children with their ages', 'pets', 'nightly rate AND the total stay cost', 'free-cancellation deadline']],
    ['restaurant', ['guest count (adults + kids)', 'Main Hall, Terrace, VIP', 'birthday', 'table hold grace period']],
    ['sports-club', ['courts / fields / lanes', 'number of players', 'trial workout or personal training', 'dress code and gear rental', 'PEAK vs OFF-PEAK']],
    ['entertainment', ['MANDATORY 3-POINT QUALIFICATION', 'kids’ ages', '2 adjacent lanes or rooms', 'birthday']],
    ['auto-service-detailing', ['INSTANT QUOTE', 'make, model and year', 'body type', 'drop-off or wait on site', 'will not start']],
  ] as const)('%s follows its agreed workflow', (slug, phrases) => {
    const text = rules(slug).toLowerCase();
    for (const phrase of phrases) expect(text).toContain(phrase.toLowerCase());
  });

  it.each(INDUSTRY_TEMPLATE_SLUGS)('%s does not duplicate generic prompt rules', (slug) => {
    const text = rules(slug);
    expect(text.length).toBeLessThanOrEqual(3000);
    expect(text).not.toContain('Until online booking');
    expect(text).not.toContain('Only state prices, durations and services');
    expect(text).not.toMatch(/never confirm room availability/i);
  });
});
