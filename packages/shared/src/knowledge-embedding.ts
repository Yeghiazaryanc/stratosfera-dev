import { KNOWLEDGE_EMBEDDING_DIMENSIONS } from './knowledge';

/**
 * Deterministic, offline "embedding" via Unicode-aware feature hashing.
 *
 * Not semantic — but lexically meaningful: texts that share words, word stems,
 * or character trigrams (in Armenian, Russian or English, and across Armenian
 * script ↔ Latin transliteration) land close in cosine space. Used by the mock
 * embedding provider (dev/CI without an OpenAI key) and the demo seed, so both
 * produce byte-identical vectors.
 */

const ARMENIAN_TO_LATIN: Readonly<Record<string, string>> = {
  ա: 'a',
  բ: 'b',
  գ: 'g',
  դ: 'd',
  ե: 'e',
  զ: 'z',
  է: 'e',
  ը: 'y',
  թ: 't',
  ժ: 'zh',
  ի: 'i',
  լ: 'l',
  խ: 'x',
  ծ: 'c',
  կ: 'k',
  հ: 'h',
  ձ: 'dz',
  ղ: 'gh',
  ճ: 'ch',
  մ: 'm',
  յ: 'y',
  ն: 'n',
  շ: 'sh',
  ո: 'o',
  չ: 'ch',
  պ: 'p',
  ջ: 'j',
  ռ: 'r',
  ս: 's',
  վ: 'v',
  տ: 't',
  ր: 'r',
  ց: 'c',
  ւ: 'v',
  փ: 'p',
  ք: 'q',
  օ: 'o',
  ֆ: 'f',
  և: 'ev',
};

const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

/** Armenian `ու` is a single vowel /u/. */
function transliterate(token: string): string {
  let out = '';
  const chars = Array.from(token.replace(/ու/g, 'u'));
  for (const ch of chars) {
    out += ARMENIAN_TO_LATIN[ch] ?? CYRILLIC_TO_LATIN[ch] ?? ch;
  }
  return out;
}

/** Lowercase, NFKC, drop Armenian intra-word marks (՛ ՜ ՞) and translit "@" (= ը). */
export function normalizeForEmbedding(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[՛-՞@]/g, '');
}

export function tokenizeForEmbedding(text: string): string[] {
  return normalizeForEmbedding(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** 32-bit FNV-1a over UTF-16 code units. */
function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function addFeature(vec: Float64Array, feature: string, weight: number): void {
  const h = fnv1a(feature);
  const index = h % vec.length;
  // Independent sign bit reduces collision bias.
  const sign = (fnv1a(`s:${feature}`) & 1) === 0 ? 1 : -1;
  vec[index] = (vec[index] ?? 0) + sign * weight;
}

function addTrigrams(vec: Float64Array, token: string, prefix: string, weight: number): void {
  const padded = Array.from(`^${token}$`);
  if (padded.length < 3) return;
  for (let i = 0; i + 3 <= padded.length; i++) {
    addFeature(vec, `${prefix}${padded.slice(i, i + 3).join('')}`, weight);
  }
}

const STEM_LENGTH = 5;

/** High-frequency function words (EN / RU / HY / HY-translit): near-zero weight. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'is',
  'are',
  'was',
  'be',
  'i',
  'you',
  'we',
  'my',
  'your',
  'our',
  'it',
  'to',
  'of',
  'in',
  'on',
  'for',
  'and',
  'or',
  'can',
  'do',
  'does',
  'what',
  'where',
  'how',
  'when',
  'much',
  'many',
  'there',
  'with',
  'at',
  'me',
  'us',
  'is',
  'any',
  'have',
  'has',
  'и',
  'в',
  'во',
  'на',
  'с',
  'у',
  'а',
  'ли',
  'где',
  'как',
  'что',
  'это',
  'есть',
  'я',
  'вы',
  'мы',
  'можно',
  'сколько',
  'для',
  'по',
  'не',
  'ко',
  'к',
  'же',
  'ու',
  'և',
  'է',
  'են',
  'եմ',
  'ես',
  'դու',
  'կա',
  'ինչ',
  'որտեղ',
  'ինչպես',
  'մենք',
  'մեր',
  'ձեր',
  'համար',
  'հետ',
  'թե',
  'որ',
  'ka',
  'e',
  'en',
  'inch',
  'vortex',
  'vonc',
  'mer',
  'dzer',
]);

export function hashEmbedding(
  text: string,
  dimensions: number = KNOWLEDGE_EMBEDDING_DIMENSIONS,
): number[] {
  const vec = new Float64Array(dimensions);
  for (const token of tokenizeForEmbedding(text)) {
    if (STOP_WORDS.has(token)) {
      addFeature(vec, `w:${token}`, 0.1);
      continue;
    }
    const chars = Array.from(token);
    addFeature(vec, `w:${token}`, 1);
    if (chars.length > STEM_LENGTH)
      addFeature(vec, `p:${chars.slice(0, STEM_LENGTH).join('')}`, 0.7);
    addTrigrams(vec, token, 't:', 0.35);

    const latin = transliterate(token);
    if (latin !== token) {
      addFeature(vec, `w:${latin}`, 0.6);
      const latinChars = Array.from(latin);
      if (latinChars.length > STEM_LENGTH) {
        addFeature(vec, `p:${latinChars.slice(0, STEM_LENGTH).join('')}`, 0.4);
      }
      addTrigrams(vec, latin, 't:', 0.2);
    }
  }

  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  const out = new Array<number>(dimensions).fill(0);
  if (norm === 0) {
    // Empty / symbol-only input: a fixed unit vector keeps cosine distance defined.
    out[0] = 1;
    return out;
  }
  for (let i = 0; i < dimensions; i++) out[i] = (vec[i] ?? 0) / norm;
  return out;
}

/** Serialises a vector as a pgvector literal (`[0.1,0.2,…]`). */
export function toPgVectorLiteral(vector: readonly number[]): string {
  for (const v of vector) {
    if (!Number.isFinite(v)) throw new Error('Embedding contains a non-finite value');
  }
  return `[${vector.join(',')}]`;
}
