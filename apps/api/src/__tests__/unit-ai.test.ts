import { type BusinessHours, DEFAULT_BUSINESS_HOURS } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import {
  detectLanguage,
  languageTagOf,
  messageLocale,
  replyLanguage,
} from '../modules/ai/language';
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
    priceStatus: 'SET',
    currency: 'AMD',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'Մատնահարդարում / Gel manicure',
    description: null,
    durationMinutes: 75,
    priceMinor: 10_000,
    priceStatus: 'SET',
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
    // Translit relative dates / weekdays (staging regression: "vaxy" read as today).
    ['barev, vaxy 14:00 azat jam uneq?', 'hy-translit'],
    ['myusor kiraki?', 'hy-translit'],
    ['yerek, choreqshabti?', 'hy-translit'],
    ['vaghva hingshabti', 'hy-translit'],
    // A single unambiguous translit word is enough (staging: "myusor 15:00" got English).
    ['myusor 15:00', 'hy-translit'],
    ['vaxy?', 'hy-translit'],
    ['aysorva 12:00', 'hy-translit'],
    ['Barev', 'hy-translit'],
    // Ambiguous words alone still need context; other languages are untouched.
    ['erek 15:00', 'auto'],
    ['urbat', 'auto'],
    ['shabat 15:00', 'auto'],
    ['Can I come tomorrow at 15:00?', 'en'],
    ['Yarın saat 15:00 müsait misiniz?', 'auto'],
    ['Можно завтра в 15:00?', 'ru'],
    ['Здравствуйте, сколько стоит?', 'ru'],
    ['Hi, how much is a haircut?', 'en'],
    ['Can I book an appointment for tomorrow?', 'en'],
    // Arabic script (MSA and dialect).
    ['مرحبا، هل لديكم موعد متاح غدا؟', 'ar'],
    ['السلام عليكم، بكم قص الشعر؟', 'ar'],
    // Other Latin-script languages are never forced into English.
    ['Bonjour, avez-vous un rendez-vous demain ?', 'auto'],
    ['Hola, ¿tienen una cita disponible mañana por la tarde?', 'auto'],
    ['Hallo, haben Sie morgen einen Termin frei?', 'auto'],
    ['Ciao, avete un appuntamento libero domani?', 'auto'],
    ['Olá, vocês têm horário amanhã?', 'auto'],
    // Short / ambiguous Latin text: cross-language words are not an English signal.
    ['No, a las 15:00', 'auto'],
    ['OK, merci', 'auto'],
    ['ok', 'auto'],
    ['super', 'auto'],
  ] as const)('%s → %s', (text, expected) => {
    expect(detectLanguage(text)).toBe(expected);
  });

  it('picks the dominant non-Latin script in mixed messages', () => {
    // Arabic message quoting an Armenian service name.
    expect(detectLanguage('أريد حجز «Սանրվածք» غدا الساعة العاشرة من فضلك')).toBe('ar');
    // Arabic message quoting a Russian service name.
    expect(detectLanguage('هل يمكنني حجز «Маникюр» يوم السبت؟')).toBe('ar');
    // Armenian message quoting a Cyrillic word.
    expect(detectLanguage('Ուզում եմ գրանցվել «Маникюр»-ի համար վաղը')).toBe('hy');
  });
});

describe('language helpers', () => {
  it('maps canned-text locales: Arabic / other languages fall back to the tenant default', () => {
    expect(replyLanguage('hy-translit')).toBe('hy');
    expect(replyLanguage('ru')).toBe('ru');
    expect(replyLanguage('ar')).toBe('en');
    expect(replyLanguage('auto', 'hy')).toBe('hy');
    expect(messageLocale('مرحبا', 'ru')).toBe('ru');
    expect(messageLocale('Bonjour, merci', 'hy')).toBe('hy');
    expect(messageLocale('barev, vaxy tex ka?', 'en')).toBe('hy');
  });

  it('keeps Arabic as a concrete tag (voice), auto as undetermined', () => {
    expect(languageTagOf('ar')).toBe('ar');
    expect(languageTagOf('hy-translit')).toBe('hy');
    expect(languageTagOf('auto')).toBeNull();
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
  });

  it('mirrors the latest message language even when it is not a primary language', () => {
    // Existing workspaces still store only HY / RU / EN.
    const prompt = buildSystemPrompt({ ...base, supportedLanguages: ['hy', 'ru', 'en'] });
    expect(prompt).toMatch(/ARABIC: understand Modern Standard Arabic/);
    expect(prompt).toContain('ALWAYS reply in the language of the customer’s LATEST message');
    expect(prompt).toContain('the latest message wins over the conversation history');
    expect(prompt).toContain('Never default to English');
    expect(prompt).not.toMatch(/not supported, reply in English/);
    // No turn language given → no per-turn directive.
    expect(prompt).not.toContain('THIS TURN:');
  });

  it.each([
    ['hy', 'reply in Armenian script (հայատառ)'],
    ['hy-translit', 'reply in clean Armenian script (հայատառ), never in transliteration'],
    ['ru', 'reply in Russian'],
    ['ar', 'reply in Arabic script'],
    ['en', 'reply in English'],
    ['auto', 'reply in exactly that language'],
  ] as const)('adds an explicit THIS TURN directive for %s', (lang, directive) => {
    const prompt = buildSystemPrompt({ ...base, latestMessageLanguage: lang });
    expect(prompt).toContain(`THIS TURN: `);
    expect(prompt).toContain(directive);
  });

  it('switches language mid-conversation: an Arabic turn after Armenian history', () => {
    const prompt = buildSystemPrompt({
      ...base,
      supportedLanguages: ['hy', 'ru', 'en'],
      latestMessageLanguage: detectLanguage('هل لديكم موعد متاح غدا؟'),
    });
    expect(prompt).toContain(
      'THIS TURN: The customer’s latest message is in Arabic: reply in Arabic script.',
    );
    expect(prompt).not.toContain('latest message is in English');
  });

  it('never forces English for French / Spanish / German turns', () => {
    for (const text of [
      'Bonjour, avez-vous un rendez-vous demain ?',
      'Hola, ¿tienen una cita mañana?',
      'Hallo, haben Sie morgen einen Termin frei?',
    ]) {
      const prompt = buildSystemPrompt({ ...base, latestMessageLanguage: detectLanguage(text) });
      expect(prompt).toContain('reply in exactly that language');
      expect(prompt).not.toContain('reply in English.');
    }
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
        nowLocal: 'Saturday, 2026-12-12 12:00',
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
