import { type BusinessHours, DEFAULT_BUSINESS_HOURS } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { detectLanguage } from '../modules/ai/language';
import type { CatalogService, LlmGenerateInput } from '../modules/ai/llm-provider';
import { createMediaPreprocessor } from '../modules/ai/media-preprocessor';
import { MockLlmProvider, composeMockReply } from '../modules/ai/mock-provider';
import { estimateCostUsdMicros } from '../modules/ai/pricing';
import { buildSystemPrompt } from '../modules/ai/prompt-builder';

const SERVICES: CatalogService[] = [
  {
    id: '00000000-0000-4000-8000-0000000000a1',
    name: "Կանացի սանրվածք / Women's haircut",
    description: 'Wash & cut',
    durationMinutes: 60,
    priceMinor: 12_000,
    currency: 'AMD',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'Մատնահարդարում / Gel manicure',
    description: null,
    durationMinutes: 75,
    priceMinor: 10_000,
    currency: 'AMD',
  },
];

const HOURS: BusinessHours = DEFAULT_BUSINESS_HOURS;

function input(
  userMessage: string,
  overrides: Partial<LlmGenerateInput['context']> = {},
): LlmGenerateInput {
  return {
    model: 'gpt-4o-mini',
    temperature: 0.3,
    maxTokens: 500,
    systemPrompt: 'system',
    history: [],
    userMessage,
    context: {
      businessName: 'Aura',
      personaName: 'Ani',
      supportedLanguages: ['hy', 'ru', 'en'],
      services: SERVICES,
      timezone: 'Asia/Yerevan',
      businessHours: HOURS,
      isAfterHours: false,
      fallbackMessage: null,
      knowledgeChunks: [],
      ...overrides,
    },
  };
}

describe('detectLanguage', () => {
  it.each([
    ['Բարև, ինչքա՞ն արժե սանրվածքը', 'hy'],
    ['barev, gner@ inchqan en?', 'hy-translit'],
    ['barev, vaxy tex ka?', 'hy-translit'],
    ['Здравствуйте, сколько стоит?', 'ru'],
    ['Hi, how much is a haircut?', 'en'],
  ] as const)('%s → %s', (text, expected) => {
    expect(detectLanguage(text)).toBe(expected);
  });
});

describe('MockLlmProvider', () => {
  it('answers translit in Armenian script with only catalog prices', () => {
    const { text, lang } = composeMockReply(input('barev, gner@ inchqan en?'));
    expect(lang).toBe('hy');
    expect(text).toMatch(/[Ա-և]/);
    expect(text).toContain('12,000 AMD');
    expect(text).toContain('10,000 AMD');
  });

  it('never quotes prices when the catalog is empty', () => {
    const { text } = composeMockReply(input('How much is a haircut?', { services: [] }));
    expect(text).not.toMatch(/AMD|\d{3}/);
  });

  it('reports hours in the customer language and appends an after-hours note', () => {
    const { text } = composeMockReply(input('Во сколько вы работаете?', { isAfterHours: true }));
    expect(text).toContain('Пн–Пт 09:00–18:00');
    expect(text).toContain('Сейчас мы закрыты');
  });

  it('returns realistic metrics and honours an aborted signal', async () => {
    const provider = new MockLlmProvider();
    const out = await provider.generateReply(input('hello'), new AbortController().signal);
    expect(out.promptTokens).toBeGreaterThan(0);
    expect(out.latencyMs).toBeGreaterThan(0);
    const aborted = new AbortController();
    aborted.abort();
    await expect(provider.generateReply(input('hello'), aborted.signal)).rejects.toThrow();
  });
});

describe('estimateCostUsdMicros', () => {
  it('uses integer micros and rounds up', () => {
    // 1000 * 0.15 + 500 * 0.60 = 450 micros.
    expect(estimateCostUsdMicros('gpt-4o-mini', 1_000, 500)).toBe(450);
    expect(estimateCostUsdMicros('gpt-4o-mini', 1, 0)).toBe(1);
    expect(estimateCostUsdMicros('unknown-model', 1, 1)).toBeNull();
  });
});

describe('buildSystemPrompt', () => {
  const base = {
    businessName: 'Aura Beauty Studio',
    personaName: 'Ani',
    toneOfVoice: 'friendly_professional',
    supportedLanguages: ['hy', 'ru', 'en'],
    systemPromptOverride: null,
    fallbackMessage: null,
    timezone: 'Asia/Yerevan',
    businessHours: HOURS,
    isAfterHours: false,
    services: SERVICES,
    knowledgeChunks: [],
  } as const;

  it('includes translit/language rules, the exact catalog and no-hallucination rules', () => {
    const prompt = buildSystemPrompt(base);
    expect(prompt).toContain('barev, vaxy tex ka?');
    expect(prompt).toMatch(/reply in clean, correct Armenian script/);
    expect(prompt).toContain("Կանացի սանրվածք / Women's haircut: 12,000 AMD, 60 min — Wash & cut");
    expect(prompt).toMatch(/Never invent services, prices/);
    expect(prompt).toContain('Mon–Fri 09:00–18:00; Sat–Sun closed');
  });

  it('is deterministic and appends the override last', () => {
    const withOverride = buildSystemPrompt({
      ...base,
      systemPromptOverride: 'Always reply in Russian.',
    });
    expect(buildSystemPrompt(base)).toBe(buildSystemPrompt(base));
    expect(withOverride.trim().endsWith('Always reply in Russian.')).toBe(true);
  });

  it('marks the business as closed after hours', () => {
    expect(buildSystemPrompt({ ...base, isAfterHours: true })).toMatch(/currently CLOSED/);
  });

  it('lists all enabled AI languages and always answers Armenian in Armenian script', () => {
    const prompt = buildSystemPrompt({
      ...base,
      supportedLanguages: ['hy', 'en', 'ru', 'de', 'fr', 'it', 'ar', 'es', 'pt'],
    });
    for (const label of [
      'German (Deutsch)',
      'French (Français)',
      'Arabic (العربية, incl. regional dialects)',
      'Portuguese',
    ]) {
      expect(prompt).toContain(label);
    }
    expect(prompt).toContain('ALWAYS reply in clean, correct Armenian script (հայատառ)');
    expect(prompt).toMatch(/transliteration \/ armeng/);
    expect(prompt).toMatch(/ARABIC: understand Modern Standard Arabic and regional dialects/);
    // The Arabic rule only appears when Arabic is enabled.
    expect(buildSystemPrompt(base)).not.toMatch(/ARABIC:/);
  });

  it('describes 24/7 businesses as always open', () => {
    const prompt = buildSystemPrompt({ ...base, is24x7: true, isAfterHours: false });
    expect(prompt).toContain('OPEN 24/7');
    expect(prompt).not.toContain('Mon–Fri 09:00–18:00');
  });

  it('adds contact-preference, deposit, upsell and waitlist booking rules when tools are on', () => {
    const prompt = buildSystemPrompt({
      ...base,
      booking: {
        bookingMode: 'HOURLY',
        today: '2026-12-12',
        nowIso: '2026-12-12T08:00:00.000Z',
        customerName: null,
        upcomingBookings: [],
        businessAddress: null,
        googleMapsUrl: null,
      },
    });
    expect(prompt).toMatch(/phone\/WhatsApp number or email/);
    expect(prompt).toMatch(
      /name only and briefly mention that automated reminders will not be sent/,
    );
    expect(prompt).toContain('`depositPaymentUrl`');
    expect(prompt).toMatch(/at most ONE short, polite suggestion/);
    expect(prompt).toContain('`nextAvailableSlots`');
    expect(prompt).toContain('join_waitlist');
  });
});

describe('MediaPreprocessor', () => {
  const signal = new AbortController().signal;

  it('passes text through and falls back for media when vision is disabled', async () => {
    const pre = createMediaPreprocessor({ fallbackMessage: 'Text only please' });
    await expect(
      pre.preprocess({ contentType: 'TEXT', body: 'hi' }, { visionEnabled: false }, signal),
    ).resolves.toEqual({ kind: 'pass', text: 'hi' });
    await expect(
      pre.preprocess({ contentType: 'AUDIO', body: '' }, { visionEnabled: false }, signal),
    ).resolves.toEqual({ kind: 'fallback', text: 'Text only please', reason: 'vision_disabled' });
  });

  it('routes media to a registered adapter when enabled (Phase 2/4 hook)', async () => {
    const pre = createMediaPreprocessor({
      adapters: { IMAGE: { toText: () => Promise.resolve('A photo of red nails') } },
    });
    await expect(
      pre.preprocess({ contentType: 'IMAGE', body: 'x' }, { visionEnabled: true }, signal),
    ).resolves.toEqual({ kind: 'pass', text: 'A photo of red nails' });
    await expect(
      pre.preprocess({ contentType: 'DOCUMENT', body: 'x' }, { visionEnabled: true }, signal),
    ).resolves.toMatchObject({ kind: 'fallback', reason: 'adapter_unavailable' });
  });
});
