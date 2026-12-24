import { type DetectedLanguage, type LanguageCode, LanguageCodeSchema } from '@stratosfera/shared';

const ARMENIAN_SCRIPT = /[\u0531-\u0556\u0561-\u0587\uFB13-\uFB17]/gu;
const CYRILLIC = /[\u0400-\u04FF]/gu;
const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/gu;

/**
 * Unambiguous English function / booking words. Deliberately excludes words
 * shared with other Latin-script languages (no, ok, a, in, super, me, do, i,
 * an, on, to, si, de, la, merci, …) so short Spanish / French / Italian
 * messages are never forced into English.
 */
const ENGLISH_MARKERS = new Set([
  'the',
  'is',
  'are',
  'was',
  'you',
  'your',
  'does',
  'have',
  'has',
  'what',
  'when',
  'where',
  'which',
  'how',
  'much',
  'many',
  'please',
  'can',
  'could',
  'would',
  'will',
  'want',
  'need',
  'with',
  'for',
  'and',
  'my',
  'this',
  'that',
  'there',
  'hello',
  'hi',
  'hey',
  'thanks',
  'thank',
  'today',
  'tomorrow',
  'morning',
  'afternoon',
  'evening',
  'available',
  'appointment',
  'book',
  'booking',
  'price',
  'cost',
  'haircut',
  'time',
  'free',
  'yes',
]);
const ENGLISH_MIN_MARKERS = 2;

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
  'vaxva',
  'vaghva',
  'aysor',
  'aysorva',
  'esor',
  'myus',
  'myusor',
  'musor',
  'mysor',
  'erek',
  'yerek',
  'erkushabti',
  'yerkushabti',
  'ereqshabti',
  'yereqshabti',
  'choreqshabti',
  'hingshabti',
  'kiraki',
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
/**
 * Translit words that exist in no other common language: one is enough, so a
 * short message like "myusor 15:00" is still Armenian. Ambiguous words
 * (erek, urbat, shabat, …) keep needing a second signal.
 */
const UNAMBIGUOUS_TRANSLIT = new Set([
  'barev',
  'vaxy',
  'vaghy',
  'vaghva',
  'vaxva',
  'aysor',
  'aysorva',
  'myusor',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z@]+/)
    .map((t) => t.replace(/@/g, ''))
    .filter((t) => t.length > 0);
}

function countMatches(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/**
 * Dominant non-Latin script by character count, so an Arabic message quoting an
 * Armenian / Russian service name stays Arabic. Ties keep hy > ru > ar.
 */
function dominantScript(text: string): 'hy' | 'ru' | 'ar' | null {
  const counts = [
    ['hy', countMatches(text, ARMENIAN_SCRIPT)],
    ['ru', countMatches(text, CYRILLIC)],
    ['ar', countMatches(text, ARABIC_SCRIPT)],
  ] as const;
  let best: (typeof counts)[number] | null = null;
  for (const entry of counts) {
    if (entry[1] > 0 && (best === null || entry[1] > best[1])) best = entry;
  }
  return best === null ? null : best[0];
}

/**
 * Heuristic detection of the customer's latest message:
 * - `hy` / `ru` / `ar` — dominant Armenian / Cyrillic / Arabic script;
 * - `hy-translit` — Armenian in Latin letters (e.g. "barev, gner@ inchqan en?");
 * - `en` — only with a clear English signal (≥ 2 unambiguous English words);
 * - `auto` — any other Latin-script language (FR / DE / ES / IT / PT, Arabizi, …)
 *   or too short to tell: the model mirrors the message's language itself.
 */
export function detectLanguage(text: string): DetectedLanguage {
  const script = dominantScript(text);
  if (script !== null) return script;
  const tokens = tokenize(text);
  let strong = 0;
  let weak = 0;
  let english = 0;
  let unambiguous = false;
  for (const token of tokens) {
    if (STRONG_TRANSLIT.has(token)) strong += 1;
    else if (WEAK_TRANSLIT.has(token)) weak += 1;
    if (ENGLISH_MARKERS.has(token)) english += 1;
    if (UNAMBIGUOUS_TRANSLIT.has(token)) unambiguous = true;
  }
  // "@" is the common Latin stand-in for Armenian "ը" (e.g. "gner@").
  if (/[a-z]@/i.test(text)) strong += 1;
  if (unambiguous || strong >= 2 || (strong >= 1 && weak >= 1)) return 'hy-translit';
  if (english >= ENGLISH_MIN_MARKERS) return 'en';
  return 'auto';
}

/**
 * Locale for canned, pre-translated texts (empty-reply fallback, reminders,
 * follow-ups), which exist only in HY / RU / EN. Translit customers get
 * Armenian; Arabic / other-language customers get `fallback` (the tenant
 * default when known). LLM replies are NOT limited to these: they mirror the
 * customer's language (see the prompt's LANGUAGE RULES).
 */
export function replyLanguage(
  detected: DetectedLanguage,
  fallback: LanguageCode = 'en',
): LanguageCode {
  switch (detected) {
    case 'hy':
    case 'hy-translit':
      return 'hy';
    case 'ru':
    case 'en':
      return detected;
    case 'ar':
    case 'auto':
      return fallback;
  }
}

/**
 * Concrete language tag of a detected language (Arabic included, translit →
 * `hy`), or `null` for `auto` (an undetermined Latin-script language) — the
 * caller then follows the text itself or a tenant default.
 */
export function languageTagOf(detected: DetectedLanguage): string | null {
  if (detected === 'auto') return null;
  return detected === 'hy-translit' ? 'hy' : detected;
}

/**
 * Locale of a templated outbound message (reminder, follow-up, review): the
 * customer's latest message when known (Arabic / other languages fall back to the
 * tenant default), else the tenant default, else EN.
 */
export function messageLocale(
  latestText: string | null | undefined,
  fallback: string,
): LanguageCode {
  const parsed = LanguageCodeSchema.safeParse(fallback);
  const tenantDefault: LanguageCode = parsed.success ? parsed.data : 'en';
  if (latestText !== undefined && latestText !== null && latestText.trim() !== '') {
    return replyLanguage(detectLanguage(latestText), tenantDefault);
  }
  return tenantDefault;
}
