import { type DetectedLanguage, type LanguageCode, LanguageCodeSchema } from '@stratosfera/shared';

const ARMENIAN_SCRIPT = /[Ա-Ֆա-ևﬓ-ﬗ]/;
const CYRILLIC = /[Ѐ-ӿ]/;

/** Distinctive Armenian-in-Latin words (unlikely in English). */
const STRONG_TRANSLIT = new Set([
  'barev',
  'barew',
  'barevdzez',
  'inchqan',
  'inchkan',
  'incqan',
  'qani',
  'gner',
  'giny',
  'gin',
  'vortex',
  'vorteg',
  'vortegh',
  'shnorhakalutyun',
  'shnorhakal',
  'merci',
  'karox',
  'karogh',
  'karoxem',
  'karoghem',
  'uzum',
  'uzumem',
  'grancvel',
  'grancvem',
  'ashxatum',
  'ashkhatum',
  'vaxy',
  'vaxe',
  'vaghy',
  'vaghe',
  'aysor',
  'hima',
  'jamy',
  'jam',
  'sanrvacq',
  'sanrvel',
  'nerkel',
  'nerkum',
  'manikyur',
  'pedikyur',
  'tex',
  'texh',
  'tegh',
  'ka',
  'chka',
  'ches',
  'inch',
  'vor',
  'erb',
  'lav',
  'xndrem',
  'khndrem',
  'axjik',
  'hayeren',
  'jan',
  'ara',
]);
const WEAK_TRANSLIT = new Set(['en', 'em', 'es', 'ek', 'enq', 'el', 'u', 'ov']);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z@]+/)
    .map((t) => t.replace(/@/g, ''))
    .filter((t) => t.length > 0);
}

/**
 * Heuristic detection for HY (Armenian script), HY Latin transliteration
 * (e.g. "barev, gner@ inchqan en?"), RU and EN. Defaults to EN.
 */
export function detectLanguage(text: string): DetectedLanguage {
  if (ARMENIAN_SCRIPT.test(text)) return 'hy';
  if (CYRILLIC.test(text)) return 'ru';
  const tokens = tokenize(text);
  let strong = 0;
  let weak = 0;
  for (const token of tokens) {
    if (STRONG_TRANSLIT.has(token)) strong += 1;
    else if (WEAK_TRANSLIT.has(token)) weak += 1;
  }
  // "@" is the common Latin stand-in for Armenian "ը" (e.g. "gner@").
  if (/[a-z]@/i.test(text)) strong += 1;
  if (strong >= 2 || (strong >= 1 && weak >= 1)) return 'hy-translit';
  return 'en';
}

/** Language the reply should be written in: translit customers get Armenian script. */
export function replyLanguage(detected: DetectedLanguage): LanguageCode {
  return detected === 'hy-translit' ? 'hy' : detected;
}

/**
 * Locale of a templated outbound message (reminder, follow-up, review): the
 * customer's latest message when known, else the tenant default, else EN.
 */
export function messageLocale(
  latestText: string | null | undefined,
  fallback: string,
): LanguageCode {
  if (latestText !== undefined && latestText !== null && latestText.trim() !== '') {
    return replyLanguage(detectLanguage(latestText));
  }
  const parsed = LanguageCodeSchema.safeParse(fallback);
  return parsed.success ? parsed.data : 'en';
}
