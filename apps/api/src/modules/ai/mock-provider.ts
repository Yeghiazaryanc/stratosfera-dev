import { type LanguageCode, formatMinorCurrency, tokenizeForEmbedding } from '@stratosfera/shared';
import { HANDOFF_TOOL_NAME } from '../conversation/handoff-tool';
import { formatBusinessHours } from './format';
import { detectLanguage, replyLanguage } from './language';
import {
  type KnowledgeSnippet,
  type LlmGenerateInput,
  type LlmGenerateOutput,
  type LlmProvider,
  LlmProviderError,
} from './llm-provider';
import { runMockBookingTurn } from './mock-booking';
import { matchServices, matchesKeyword, type NormalizedText, normalize } from './mock-nlu';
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

type Phrase =
  | 'greet'
  | 'pricesAll'
  | 'pricesMatched'
  | 'minutes'
  | 'free'
  | 'priceTbc'
  | 'noCatalog'
  | 'hours'
  | 'booking'
  | 'thanks'
  | 'help'
  | 'afterHours'
  | 'knowledge'
  | 'handoff';

const PHRASES: Readonly<Record<LanguageCode, Readonly<Record<Phrase, string>>>> = {
  hy: {
    greet: 'Բարև Ձեզ 😊',
    pricesAll: 'Ահա մեր ծառայություններն ու գները՝',
    pricesMatched: 'Ահա այս ծառայության մանրամասները՝',
    minutes: 'րոպե',
    free: 'անվճար',
    priceTbc: 'գինը կհաստատի մեր թիմը',
    noCatalog: 'Գների մասին մեր ադմինիստրատորը շուտով կտեղեկացնի Ձեզ։',
    hours: 'Մեր աշխատանքային ժամերն են՝',
    booking:
      'Խնդրում եմ գրեք ցանկալի ծառայությունը, օրը և ժամը, և մեր ադմինիստրատորը կհաստատի Ձեր գրանցումը։',
    thanks: 'Շնորհակալություն, ուրախ եմ օգնել։',
    help: 'Ինչո՞վ կարող եմ օգնել։ Կարող եմ պատմել մեր ծառայությունների, գների և աշխատանքային ժամերի մասին։',
    afterHours:
      'Այս պահին մենք փակ ենք, բայց աշխատանքային ժամերին անպայման կհաստատենք Ձեր հարցումը։',
    knowledge: 'Մեր տեղեկատվության համաձայն՝',
    handoff: 'Իհարկե։ Միացնում եմ Ձեզ մեր մենեջերի հետ, նա շուտով կպատասխանի այստեղ։',
  },
  ru: {
    greet: 'Здравствуйте! 😊',
    pricesAll: 'Вот наши услуги и цены:',
    pricesMatched: 'Вот информация по услуге:',
    minutes: 'мин',
    free: 'бесплатно',
    priceTbc: 'цену уточнит наша команда',
    noCatalog: 'Наш администратор скоро сообщит вам цены.',
    hours: 'Наш график работы:',
    booking:
      'Напишите, пожалуйста, желаемую услугу, дату и время — администратор подтвердит запись.',
    thanks: 'Спасибо, рада помочь!',
    help: 'Чем могу помочь? Могу рассказать об услугах, ценах и графике работы.',
    afterHours: 'Сейчас мы закрыты, но обязательно подтвердим ваш запрос в рабочее время.',
    knowledge: 'По нашей информации:',
    handoff: 'Конечно! Передаю ваш вопрос менеджеру — он скоро ответит вам здесь.',
  },
  en: {
    greet: 'Hello! 😊',
    pricesAll: 'Here are our services and prices:',
    pricesMatched: 'Here are the details:',
    minutes: 'min',
    free: 'free',
    priceTbc: 'price to be confirmed by our team',
    noCatalog: 'Our administrator will share prices with you shortly.',
    hours: 'Our working hours:',
    booking:
      'Please share the service, date and time you prefer — our administrator will confirm your booking.',
    thanks: 'Thank you, happy to help!',
    help: 'How can I help? I can tell you about our services, prices and working hours.',
    afterHours: "We're closed right now, but we'll confirm your request during working hours.",
    knowledge: 'According to our studio information:',
    handoff: 'Of course! I am connecting you with our manager — they will reply here shortly.',
  },
};

/** "Talk to a human" requests (HY script / armeng, RU, EN) for the mock handoff tool. */
const HANDOFF_KEYWORDS: readonly string[] = [
  'manager',
  'human',
  'operator',
  'real person',
  'live agent',
  'administrator',
  'menejer',
  'menedjer',
  'mardu',
  'менеджер',
  'оператор',
  'администратор',
  'человек',
  'մենեջեր',
  'օպերատոր',
  'ադմինիստրատոր',
  'մարդու',
];

export function wantsHumanHandoff(raw: string): boolean {
  const normalized = normalize(raw);
  return HANDOFF_KEYWORDS.some((k) => matchesKeyword(normalized, k));
}

function detectIntents(input: NormalizedText): Set<Intent> {
  const intents = new Set<Intent>();
  for (const intent of INTENTS) {
    if (INTENT_KEYWORDS[intent].some((k) => matchesKeyword(input, k))) intents.add(intent);
  }
  return intents;
}

const KNOWLEDGE_EXCERPT_MAX_CHARS = 320;
const STEM = 4;
const QUESTION_LINE = /^(Q|Հ|В|Вопрос|Question)\s*:/u;
const ANSWER_LINE = /^(A|Պ|О|Ответ|Answer)\s*:/u;

function stems(text: string): Set<string> {
  return new Set(
    tokenizeForEmbedding(text)
      .filter((t) => Array.from(t).length >= 3)
      .map((t) => Array.from(t).slice(0, STEM).join('')),
  );
}

/**
 * Picks the passage of the top-ranked chunk that best overlaps the question
 * (line / sentence granularity), so the demo reply quotes the relevant fact.
 */
export function selectKnowledgeExcerpt(question: string, chunk: KnowledgeSnippet): string | null {
  const wanted = stems(question);
  // Lines first (FAQ layouts); only over-long lines are split into sentences.
  const passages = chunk.content
    .split(/\n+/u)
    .flatMap((line) =>
      line.length > KNOWLEDGE_EXCERPT_MAX_CHARS ? line.split(/(?<=[.!?։])\s+/u) : [line],
    )
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  let best: { text: string; score: number } | null = null;
  for (const [i, passage] of passages.entries()) {
    let score = 0;
    for (const stem of stems(passage)) if (wanted.has(stem)) score += 1;
    if (score === 0) continue;
    // Q&A layouts: a matching question line is answered by the next line.
    const next = passages[i + 1];
    const isQuestion = QUESTION_LINE.test(passage) || /[?՞]/u.test(passage);
    const text =
      isQuestion && next !== undefined && ANSWER_LINE.test(next) ? `${passage} ${next}` : passage;
    if (best === null || score > best.score) best = { text, score };
  }
  if (best === null) return null;
  const chars = Array.from(best.text);
  return chars.length <= KNOWLEDGE_EXCERPT_MAX_CHARS
    ? best.text
    : `${chars.slice(0, KNOWLEDGE_EXCERPT_MAX_CHARS - 1).join('')}…`;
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

  const topChunk = context.knowledgeChunks[0];
  const excerpt =
    topChunk === undefined ? null : selectKnowledgeExcerpt(input.userMessage, topChunk);
  if (excerpt !== null) lines.push(`${p.knowledge} ${excerpt}`);

  const toList = matched.length > 0 ? matched : intents.has('price') ? context.services : [];
  if (intents.has('price') && context.services.length === 0) {
    lines.push(p.noCatalog);
  } else if (toList.length > 0) {
    lines.push(matched.length > 0 ? p.pricesMatched : p.pricesAll);
    for (const s of toList) {
      const price =
        s.priceStatus === 'UNSET'
          ? p.priceTbc
          : s.priceStatus === 'FREE'
            ? p.free
            : formatMinorCurrency(s.priceMinor, s.currency);
      lines.push(`• ${s.name} — ${price}, ${String(s.durationMinutes)} ${p.minutes}`);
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

  async generateReply(input: LlmGenerateInput, signal: AbortSignal): Promise<LlmGenerateOutput> {
    if (signal.aborted) {
      throw new LlmProviderError('aborted', 'Mock generation aborted');
    }
    const plain = composeMockReply(input);
    const handoffTurn =
      input.tools?.definitions.some((d) => d.name === HANDOFF_TOOL_NAME) === true &&
      wantsHumanHandoff(input.userMessage)
        ? await input.tools.execute(HANDOFF_TOOL_NAME, { reason: 'customer_requested_human' })
        : null;
    const bookingTurn =
      handoffTurn === null && input.tools !== undefined && input.context.booking !== undefined
        ? await runMockBookingTurn(
            input.userMessage,
            input.context,
            input.context.booking,
            input.tools,
            plain.lang,
          )
        : null;
    const text =
      handoffTurn !== null ? PHRASES[plain.lang].handoff : (bookingTurn?.text ?? plain.text);
    const toolRounds = handoffTurn !== null ? 1 : (bookingTurn?.toolRounds ?? 0);
    const promptChars =
      input.systemPrompt.length +
      input.history.reduce((sum, t) => sum + t.content.length, 0) +
      input.userMessage.length;
    const promptTokens = estimateTokens(' '.repeat(promptChars));
    const completionTokens = estimateTokens(text);
    return {
      text,
      detectedLanguage: detectLanguage(input.userMessage),
      model: input.model,
      promptTokens,
      completionTokens,
      estimatedCostUsdMicros:
        estimateCostUsdMicros(input.model, promptTokens, completionTokens) ?? 0,
      // Simulated (no real network call): base RTT + per-token generation time.
      latencyMs: 320 + completionTokens * 9 + toolRounds * 180,
      toolRounds,
    };
  }
}
