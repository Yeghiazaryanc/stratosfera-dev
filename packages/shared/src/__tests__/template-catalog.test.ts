import { describe, expect, it } from 'vitest';
import { SUPPORTED_CURRENCIES, CURRENCY_DECIMALS } from '../currency';
import { sanitizeKnowledgeDocument } from '../kb-document';
import { containsPlaceholder, sanitizeKnowledgeLine } from '../kb-sanitizer';
import {
  AUTO_SERVICE_QUALIFICATION_RULE,
  CATALOG_LOCALES,
  CATEGORY_KEYS,
  CATEGORY_LIST,
  INDUSTRY_KEYS,
  INDUSTRY_PROMPT_KEYS,
  INDUSTRY_PROMPT_LIST,
  IndustryCategorySchema,
  IndustryPromptSchema,
  type IndustryKey,
  type IndustryPromptKey,
  LEGACY_TEMPLATE_SLUG_ALIASES,
  SUB_TEMPLATE_LIST,
  SubTemplateSchema,
  type SubTemplate,
  type SubTemplateLocale,
  buildIndustryInstructions,
  getCategory,
  getSubTemplate,
  promptForIndustry,
  resolveIndustryKey,
  starterServicePrice,
  templateKbTitle,
} from '../template-catalog';

/**
 * Catalog integrity — the single gate for swapping in the client's final copy:
 * it checks structure, completeness and copy hygiene, never specific sentences.
 */

const ARMENIAN = /\p{Script=Armenian}/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
/** UTF-8 decoded as Latin-1 / CP1252 (Armenian lands on Ô/Õ/Ö, punctuation on â€). */
const MOJIBAKE = /[ÃÂÔÕÖ]|â€|\uFFFD/u;

/** Customer-facing strings of one locale. */
function localeStrings(l: SubTemplateLocale): string[] {
  return [
    l.name,
    l.description,
    l.personaName,
    l.greeting,
    l.fallbackMessage,
    ...l.services.flatMap((s) =>
      s.description === undefined ? [s.name] : [s.name, s.description],
    ),
    ...l.kb.sections.flatMap((s) => [s.heading, ...s.lines.map((line) => line.text)]),
  ];
}

const EXPECTED_MAPPING: Readonly<Record<IndustryKey, IndustryPromptKey>> = {
  medical: 'medical_dental_prompt',
  dental: 'medical_dental_prompt',
  beauty_salon: 'beauty_spa_prompt',
  aesthetic_laser: 'beauty_spa_prompt',
  spa_massage: 'beauty_spa_prompt',
  hotel: 'hospitality_prompt',
  guesthouse_resort: 'hospitality_prompt',
  restaurant: 'restaurant_cafe_prompt',
  cafe_lounge: 'restaurant_cafe_prompt',
  golf_sports_courts: 'sports_fitness_prompt',
  gym_fitness: 'sports_fitness_prompt',
  entertainment_gaming: 'entertainment_center_prompt',
  kids_party_center: 'entertainment_center_prompt',
  auto_repair_service: 'auto_service_detailing_prompt',
  auto_detailing_wrap: 'auto_service_detailing_prompt',
};

describe('template catalog completeness', () => {
  it('has the 7 categories, 15 sub-templates and 7 prompts exactly once', () => {
    expect(CATEGORY_LIST.map((c) => c.key)).toEqual([...CATEGORY_KEYS]);
    expect(SUB_TEMPLATE_LIST.map((t) => t.key).sort()).toEqual([...INDUSTRY_KEYS].sort());
    expect(INDUSTRY_PROMPT_LIST.map((p) => p.key).sort()).toEqual([...INDUSTRY_PROMPT_KEYS].sort());
    expect(CATEGORY_LIST.flatMap((c) => c.industryKeys).sort()).toEqual([...INDUSTRY_KEYS].sort());
  });

  it('maps every sub-template to its category prompt', () => {
    for (const key of INDUSTRY_KEYS) {
      const sub = getSubTemplate(key);
      expect(getCategory(sub.category).industryKeys).toContain(key);
      expect(promptForIndustry(key).key).toBe(EXPECTED_MAPPING[key]);
    }
  });

  it('categories and prompts are schema-valid', () => {
    for (const c of CATEGORY_LIST) expect(IndustryCategorySchema.parse(c)).toEqual(c);
    for (const p of INDUSTRY_PROMPT_LIST) expect(IndustryPromptSchema.parse(p)).toEqual(p);
  });
});

describe.each(SUB_TEMPLATE_LIST.map((t) => [t.key, t] as const))('%s', (_key, sub: SubTemplate) => {
  it('is schema-valid', () => {
    expect(SubTemplateSchema.safeParse(sub).success).toBe(true);
  });

  it('keeps EN and HY strictly separated and cleanly encoded', () => {
    for (const s of localeStrings(sub.locales.en)) {
      expect(s).not.toMatch(ARMENIAN);
      expect(s).not.toMatch(CYRILLIC);
    }
    for (const s of localeStrings(sub.locales.hy)) {
      expect(s, s).toMatch(ARMENIAN);
      expect(s).not.toMatch(CYRILLIC);
    }
    for (const s of [...localeStrings(sub.locales.en), ...localeStrings(sub.locales.hy)]) {
      expect(s.normalize('NFC')).toBe(s);
      expect(s).not.toMatch(MOJIBAKE);
    }
    expect(SubTemplateSchema.shape.addendum.parse(sub.addendum).join(' ')).not.toMatch(ARMENIAN);
  });

  it('has locale-parallel services and knowledge structure', () => {
    const { en, hy } = sub.locales;
    expect(hy.services.map((s) => [s.durationMinutes, s.price])).toEqual(
      en.services.map((s) => [s.durationMinutes, s.price]),
    );
    const ids = (l: SubTemplateLocale) =>
      l.kb.sections.map((s) => [s.id, s.lines.map((line) => [line.id, line.kind])]);
    expect(ids(hy)).toEqual(ids(en));
    for (const l of [en, hy]) {
      const names = l.services.map((s) => s.name.toLocaleLowerCase());
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it.each(CATALOG_LOCALES)('%s knowledge base is safe for the AI', (locale) => {
    const { kb } = sub.locales[locale];
    const lines = kb.sections.flatMap((s) => s.lines);
    // Promotions (where the client copy has them) are seeded disabled.
    const promoCount = lines.filter((l) => l.kind === 'promo').length;
    expect(promoCount).toBeGreaterThanOrEqual(0);
    for (const l of lines) if (l.kind === 'promo') expect(l.enabled).toBe(false);
    // Client copy ships with owner placeholders that must stay hidden until filled.
    expect(lines.some((l) => containsPlaceholder(l.text))).toBe(true);
    // Every "Free (or $[Price])" line keeps its free fact visible.
    const hasFreeService = sub.locales[locale].services.some((s) => s.price.kind === 'free');
    if (hasFreeService) {
      expect(lines.some((l) => sanitizeKnowledgeLine(l.text).status === 'free_stripped')).toBe(
        true,
      );
    }

    const result = sanitizeKnowledgeDocument(kb);
    expect(result.text.length).toBeGreaterThan(0);
    expect(containsPlaceholder(result.text)).toBe(false);
    // Nested client placeholders (`[e.g., … [Գին] …]`) never leak a bracket fragment.
    expect(result.text).not.toMatch(/\[|\]/u);
    expect(result.text).not.toMatch(/—\s*\(|\(\s*\)|—\s*$/mu);
    expect(result.counts.hiddenDisabled).toBe(promoCount);
    // No template sanitizes (nearly) empty right after apply.
    expect(result.counts.visible + result.counts.freeStripped).toBeGreaterThanOrEqual(3);
    for (const l of result.sections.flatMap((s) => s.lines)) {
      if (l.kind === 'promo') expect(l.output).toBeNull();
    }
  });

  it.each(CATALOG_LOCALES)('%s welcome line stays visible right after apply', (locale) => {
    const welcome = sub.locales[locale].kb.sections
      .flatMap((s) => s.lines)
      .find((l) => l.id === 'welcome');
    expect(welcome).toBeDefined();
    if (welcome === undefined) return;
    expect(containsPlaceholder(welcome.text)).toBe(false);
    expect(sanitizeKnowledgeLine(welcome.text).status).toBe('visible');
  });

  it('lists only bookable services (add-ons and passes stay in the KB)', () => {
    for (const locale of CATALOG_LOCALES) {
      for (const s of sub.locales[locale].services) {
        expect(s.name).not.toMatch(
          /extra bed|baby crib|total .*(lifts|bays)|membership|day pass/iu,
        );
      }
    }
  });

  it.each(CATALOG_LOCALES)(
    '%s instructions fit the prompt override and keep guardrails',
    (locale) => {
      const text = buildIndustryInstructions(sub, locale);
      expect(text.length).toBeLessThanOrEqual(4000);
      expect(text).toContain(sub.locales[locale].greeting);
      for (const rule of [...promptForIndustry(sub.key).rules, ...sub.addendum]) {
        expect(text).toContain(rule);
      }
      // Prompt rules are never run through the KB sanitizer.
      expect(text).toContain('$[Price]');
    },
  );

  it('has distinct per-locale knowledge titles', () => {
    expect(templateKbTitle(sub, 'en')).not.toBe(templateKbTitle(sub, 'hy'));
    expect(templateKbTitle(sub, 'hy')).toMatch(ARMENIAN);
  });
});

describe('starter prices', () => {
  it('maps fixed / free / unset to stored price + status', () => {
    expect(starterServicePrice({ kind: 'fixed', amountAmd: 12_000 }, 'AMD')).toEqual({
      priceMinor: 12_000,
      priceStatus: 'SET',
    });
    expect(starterServicePrice({ kind: 'free' }, 'USD')).toEqual({
      priceMinor: 0,
      priceStatus: 'FREE',
    });
    expect(starterServicePrice({ kind: 'unset' }, 'USD')).toEqual({
      priceMinor: 0,
      priceStatus: 'UNSET',
    });
  });

  it('produces positive whole major units for every fixed price in every currency', () => {
    for (const sub of SUB_TEMPLATE_LIST) {
      for (const service of sub.locales.en.services) {
        for (const currency of SUPPORTED_CURRENCIES) {
          const { priceMinor, priceStatus } = starterServicePrice(service.price, currency);
          expect(Number.isSafeInteger(priceMinor)).toBe(true);
          if (priceStatus === 'SET') {
            expect(priceMinor).toBeGreaterThan(0);
            expect(priceMinor % 10 ** CURRENCY_DECIMALS[currency]).toBe(0);
          } else {
            expect(priceMinor).toBe(0);
          }
        }
      }
    }
  });
});

describe('resolveIndustryKey', () => {
  it('accepts catalog keys and every legacy slug', () => {
    for (const key of INDUSTRY_KEYS) expect(resolveIndustryKey(key)).toBe(key);
    for (const [slug, key] of Object.entries(LEGACY_TEMPLATE_SLUG_ALIASES)) {
      expect(resolveIndustryKey(slug)).toBe(key);
    }
  });

  it.each(['nope', '__proto__', 'constructor', 'toString', ''])('rejects %j', (value) => {
    expect(resolveIndustryKey(value)).toBeNull();
  });
});

describe('industry prompt workflows (agreed with the client)', () => {
  const text = (key: IndustryPromptKey) =>
    (INDUSTRY_PROMPT_LIST.find((p) => p.key === key)?.rules ?? []).join('\n').toLowerCase();

  it.each([
    [
      'medical_dental_prompt',
      [
        'ACUTE PAIN / EMERGENCY',
        'skip any upsell',
        'earliest available slot',
        'Insurance: <provider>, Policy: <number>',
        'NO DIAGNOSIS',
        'lab results',
      ],
    ],
    [
      'beauty_spa_prompt',
      ['PREPARATION & CONTRAINDICATIONS', 'allergies', 'qualifying question', 'SPECIALIST ROUTING'],
    ],
    [
      'hospitality_prompt',
      [
        'MANDATORY 3-POINT QUALIFICATION',
        'check-in date',
        'check-out date',
        'children with their ages',
        'pets',
        'nightly rate AND the total stay cost',
        'free-cancellation deadline',
      ],
    ],
    [
      'restaurant_cafe_prompt',
      [
        'guest count (adults + kids)',
        'Main Hall, Terrace, VIP',
        'birthday',
        'table hold grace period',
      ],
    ],
    [
      'sports_fitness_prompt',
      [
        'courts / fields / lanes',
        'number of players',
        'trial workout or personal training',
        'dress code and gear rental',
        'PEAK vs OFF-PEAK',
      ],
    ],
    [
      'entertainment_center_prompt',
      ['MANDATORY 3-POINT QUALIFICATION', 'kids’ ages', '2 adjacent lanes or rooms', 'birthday'],
    ],
    [
      'auto_service_detailing_prompt',
      [
        'INSTANT QUOTE',
        'make, model and year',
        'body type',
        'drop-off or wait on site',
        'will not start',
      ],
    ],
  ] as const)('%s keeps its workflow', (key, phrases) => {
    for (const phrase of phrases) expect(text(key)).toContain(phrase.toLowerCase());
  });

  it('auto service keeps the 4-question qualification in both locales', () => {
    for (const locale of CATALOG_LOCALES) {
      const prompt = buildIndustryInstructions(getSubTemplate('auto_repair_service'), locale);
      expect(prompt).toContain(AUTO_SERVICE_QUALIFICATION_RULE);
      expect(prompt).toContain('մակնիշ / մոդել / տարեթիվ');
    }
  });

  it.each(INDUSTRY_PROMPT_KEYS)('%s does not duplicate generic prompt rules', (key) => {
    const rules = text(key);
    expect(rules).not.toContain('until online booking');
    expect(rules).not.toContain('only state prices, durations and services');
    expect(rules).not.toMatch(/never confirm room availability/i);
    expect(rules).toContain('unfilled details');
    // Client-document adaptation: no template variables, no generic platform
    // rules (they live once in buildSystemPrompt), no features we do not ship.
    expect(rules).not.toMatch(/\{\{|\}\}/u);
    expect(rules).not.toMatch(
      /choice close|markdown|translit|smart upsell|\[friend \/ referral\]/u,
    );
    expect(rules).not.toMatch(/tts|vip plan|priority waitlist|voice repl/u);
  });

  it('hospitality pricing relies on the tool totals, never mental math', () => {
    const rules = text('hospitality_prompt');
    expect(rules).toContain('`nightscount` and `totalpriceminor`');
    expect(rules).toContain('never calculate a total yourself');
    expect(rules).toContain('only when the knowledge base gives a price');
  });

  it('medical emergency wording stays locale-neutral (1-03 only in the HY KB)', () => {
    const rules = text('medical_dental_prompt');
    expect(rules).toContain('local emergency services or go to the nearest er');
    expect(rules).not.toContain('1-03');
    const hyKb = getSubTemplate('medical').locales.hy.kb.sections.flatMap((s) => s.lines);
    expect(hyKb.some((l) => l.text.includes('1-03'))).toBe(true);
    const enKb = getSubTemplate('medical').locales.en.kb.sections.flatMap((s) => s.lines);
    expect(enKb.some((l) => l.text.includes('1-03'))).toBe(false);
  });

  it('restaurant and cafe free-reservation tables stay FREE services', () => {
    for (const key of ['restaurant', 'cafe_lounge'] as const) {
      for (const locale of CATALOG_LOCALES) {
        const kinds = getSubTemplate(key).locales[locale].services.map((s) => s.price.kind);
        expect(kinds.filter((k) => k === 'free').length).toBeGreaterThanOrEqual(2);
      }
    }
  });
});
