import { type LanguageCode, formatMinorCurrency } from '@stratosfera/shared';
import { formatBusinessHours } from './format';
import { detectLanguage, replyLanguage } from './language';
import {
  type CatalogService,
  type LlmGenerateInput,
  type LlmGenerateOutput,
  type LlmProvider,
  LlmProviderError,
} from './llm-provider';
import { estimateCostUsdMicros } from './pricing';

/**
 * Deterministic, offline LLM stand-in (used when OPENAI_API_KEY is absent or
 * LLM_PROVIDER=mock). It understands HY / HY-translit / RU / EN intents, quotes
 * only the tenant's real catalog, and reports realistic simulated metrics.
 */

const INTENTS = ['greeting', 'price', 'hours', 'booking', 'thanks'] as const;
type Intent = (typeof INTENTS)[number];

const INTENT_KEYWORDS: Readonly<Record<Intent, readonly string[]>> = {
  greeting: [
    'barev',
    'barew',
    'hello',
    'hi',
    'hey',
    'привет',
    'здравств',
    'добрый',
    'բարև',
    'բարեւ',
  ],
  price: [
    'gin',
    'giny',
    'gner',
    'inchqan',
    'inchkan',
    'incqan',
    'qani',
    'price',
    'cost',
    'how much',
    'цен',
    'сколько',
    'стоим',
    'прайс',
    'գին',
    'գներ',
    'ինչքան',
    'որքան',
    'արժե',
  ],
  hours: [
    'jam',
    'jamy',
    'jamer',
    'ashxatum',
    'ashkhatum',
    'hours',
    'open',
    'close',
    'работа',
    'график',
    'часы',
    'ժամ',
    'աշխատ',
  ],
  booking: [
    'grancvel',
    'grancvem',
    'granc',
    'book',
    'appointment',
    'reserve',
    'запис',
    'бронир',
    'գրանց',
    'ամրագր',
  ],
  thanks: ['merci', 'shnorhakal', 'thank', 'спасибо', 'շնորհակալ'],
};

/** Service categories: customer keywords → words that identify the service by name. */
const SERVICE_CATEGORIES: readonly {
  keywords: readonly string[];
  nameAnchors: readonly string[];
}[] = [
  {
    keywords: [
      'haircut',
      'hair cut',
      'sanrvacq',
      'sanrvac',
      'sanrvel',
      'սանրվ',
      'стрижк',
      'подстри',
    ],
    nameAnchors: ['haircut', 'սանրվածք', 'стрижк'],
  },
  {
    keywords: ['color', 'colour', 'dye', 'nerk', 'ներկ', 'окраш', 'покрас'],
    nameAnchors: ['color', 'colour', 'ներկ', 'окраш'],
  },
  {
    keywords: [
      'manicure',
      'nail',
      'manikyur',
      'maniqur',
      'մանիկյուր',
      'մատնահարդար',
      'маникюр',
      'ногт',
    ],
    nameAnchors: ['manicure', 'մատնահարդար', 'маникюр'],
  },
  {
    keywords: ['pedicure', 'pedikyur', 'պեդիկյուր', 'ոտնահարդար', 'педикюр'],
    nameAnchors: ['pedicure', 'ոտնահարդար', 'педикюр'],
  },
  {
    keywords: ['facial', 'face', 'demq', 'դեմք', 'лиц', 'чистк'],
    nameAnchors: ['facial', 'դեմք', 'лиц'],
  },
];

type Phrase =
  | 'greet'
  | 'pricesAll'
  | 'pricesMatched'
  | 'minutes'
  | 'noCatalog'
  | 'hours'
  | 'booking'
  | 'thanks'
  | 'help'
  | 'afterHours';

const PHRASES: Readonly<Record<LanguageCode, Readonly<Record<Phrase, string>>>> = {
  hy: {
    greet: 'Բարև Ձեզ 😊',
    pricesAll: 'Ահա մեր ծառայություններն ու գները՝',
    pricesMatched: 'Ահա այս ծառայության մանրամասները՝',
    minutes: 'րոպե',
    noCatalog: 'Գների մասին մեր ադմինիստրատորը շուտով կտեղեկացնի Ձեզ։',
    hours: 'Մեր աշխատանքային ժամերն են՝',
    booking:
      'Խնդրում եմ գրեք ցանկալի ծառայությունը, օրը և ժամը, և մեր ադմինիստրատորը կհաստատի Ձեր գրանցումը։',
    thanks: 'Շնորհակալություն, ուրախ եմ օգնել։',
    help: 'Ինչո՞վ կարող եմ օգնել։ Կարող եմ պատմել մեր ծառայությունների, գների և աշխատանքային ժամերի մասին։',
    afterHours:
      'Այս պահին մենք փակ ենք, բայց աշխատանքային ժամերին անպայման կհաստատենք Ձեր հարցումը։',
  },
  ru: {
    greet: 'Здравствуйте! 😊',
    pricesAll: 'Вот наши услуги и цены:',
    pricesMatched: 'Вот информация по услуге:',
    minutes: 'мин',
    noCatalog: 'Наш администратор скоро сообщит вам цены.',
    hours: 'Наш график работы:',
    booking:
      'Напишите, пожалуйста, желаемую услугу, дату и время — администратор подтвердит запись.',
    thanks: 'Спасибо, рада помочь!',
    help: 'Чем могу помочь? Могу рассказать об услугах, ценах и графике работы.',
    afterHours: 'Сейчас мы закрыты, но обязательно подтвердим ваш запрос в рабочее время.',
  },
  en: {
    greet: 'Hello! 😊',
    pricesAll: 'Here are our services and prices:',
    pricesMatched: 'Here are the details:',
    minutes: 'min',
    noCatalog: 'Our administrator will share prices with you shortly.',
    hours: 'Our working hours:',
    booking:
      'Please share the service, date and time you prefer — our administrator will confirm your booking.',
    thanks: 'Thank you, happy to help!',
    help: 'How can I help? I can tell you about our services, prices and working hours.',
    afterHours: "We're closed right now, but we'll confirm your request during working hours.",
  },
};

interface NormalizedText {
  text: string;
  tokens: readonly string[];
}

function normalize(raw: string): NormalizedText {
  // Strip Armenian intra-word punctuation (՞ ՛ ՜) and Latin "@" (= "ը").
  const text = raw.toLowerCase().replace(/[՛-՞@]/g, '');
  return { text, tokens: text.split(/[^\p{L}]+/u).filter((t) => t.length > 0) };
}

function matchesKeyword({ text, tokens }: NormalizedText, keyword: string): boolean {
  if (keyword.includes(' ')) return text.includes(keyword);
  return tokens.some((t) => (keyword.length <= 2 ? t === keyword : t.startsWith(keyword)));
}

function detectIntents(input: NormalizedText): Set<Intent> {
  const intents = new Set<Intent>();
  for (const intent of INTENTS) {
    if (INTENT_KEYWORDS[intent].some((k) => matchesKeyword(input, k))) intents.add(intent);
  }
  return intents;
}

function matchServices(
  input: NormalizedText,
  services: readonly CatalogService[],
): CatalogService[] {
  const anchors = SERVICE_CATEGORIES.filter((c) =>
    c.keywords.some((k) => matchesKeyword(input, k)),
  ).flatMap((c) => c.nameAnchors);
  return services.filter((s) => {
    const name = s.name.toLowerCase();
    return anchors.some((a) => name.includes(a));
  });
}

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function composeMockReply(input: LlmGenerateInput): { text: string; lang: LanguageCode } {
  const { context } = input;
  const detected = detectLanguage(input.userMessage);
  const preferred = replyLanguage(detected);
  const lang: LanguageCode = context.supportedLanguages.includes(preferred) ? preferred : 'en';
  const p = PHRASES[lang];
  const normalized = normalize(input.userMessage);
  const intents = detectIntents(normalized);
  const matched = matchServices(normalized, context.services);

  const lines: string[] = [];
  if (intents.has('greeting')) lines.push(p.greet);

  const toList = matched.length > 0 ? matched : intents.has('price') ? context.services : [];
  if (intents.has('price') && context.services.length === 0) {
    lines.push(p.noCatalog);
  } else if (toList.length > 0) {
    lines.push(matched.length > 0 ? p.pricesMatched : p.pricesAll);
    for (const s of toList) {
      lines.push(
        `• ${s.name} — ${formatMinorCurrency(s.priceMinor, s.currency)}, ${String(s.durationMinutes)} ${p.minutes}`,
      );
    }
  }
  if (intents.has('hours')) {
    lines.push(`${p.hours} ${formatBusinessHours(context.businessHours, lang)}`);
  }
  if (intents.has('booking')) lines.push(p.booking);
  if (intents.has('thanks') && lines.length === 0) lines.push(p.thanks);
  if (lines.length === 0 || (lines.length === 1 && intents.has('greeting'))) lines.push(p.help);
  if (context.isAfterHours) lines.push(p.afterHours);

  return { text: lines.join('\n'), lang };
}

export class MockLlmProvider implements LlmProvider {
  readonly name = 'mock' as const;

  generateReply(input: LlmGenerateInput, signal: AbortSignal): Promise<LlmGenerateOutput> {
    if (signal.aborted) {
      return Promise.reject(new LlmProviderError('aborted', 'Mock generation aborted'));
    }
    const { text } = composeMockReply(input);
    const promptChars =
      input.systemPrompt.length +
      input.history.reduce((sum, t) => sum + t.content.length, 0) +
      input.userMessage.length;
    const promptTokens = estimateTokens(' '.repeat(promptChars));
    const completionTokens = estimateTokens(text);
    return Promise.resolve({
      text,
      detectedLanguage: detectLanguage(input.userMessage),
      model: input.model,
      promptTokens,
      completionTokens,
      estimatedCostUsdMicros:
        estimateCostUsdMicros(input.model, promptTokens, completionTokens) ?? 0,
      // Simulated (no real network call): base RTT + per-token generation time.
      latencyMs: 320 + completionTokens * 9,
    });
  }
}
