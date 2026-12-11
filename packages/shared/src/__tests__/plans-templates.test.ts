import { describe, expect, it } from 'vitest';
import { BusinessHoursSchema } from '../business-hours';
import { PLAN_TIERS, PLAN_TIER_IDS, PLAN_TIER_LIST, TRIAL_DAYS, TRIAL_PLAN_TIER } from '../plans';
import {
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
  it('defines exactly the 6 verticals', () => {
    expect(Object.keys(INDUSTRY_TEMPLATES).sort()).toEqual([...INDUSTRY_TEMPLATE_SLUGS].sort());
    expect(INDUSTRY_TEMPLATE_LIST).toHaveLength(6);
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
