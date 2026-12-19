/**
 * Knowledge-base sanitizer — the single source of truth for what the AI may
 * read from the knowledge base (RAG chunks, indexing, dashboard Live Preview).
 *
 * Pure and deterministic. Rules, per line:
 * 1. A line holding an unfilled template placeholder (`$[Price]`, `[Գին]`,
 *    `[e.g., …]`, `[Insert …]`, `[Clinic Name]`, …) is hidden…
 * 2. …unless it is a "Free" / "Անվճար" line: then only the placeholder clause
 *    (`(or $[Price])`, `(կամ [Գին] դրամ)`, `or $[Price]`) is stripped. If a
 *    placeholder still remains, the line is hidden — raw brackets never leak.
 * 3. Disabled lines (template promos are seeded disabled) are hidden.
 *
 * Ordinary brackets are kept: `[1]`, markdown links `[text](url)`,
 * `[Friend / Referral]`. NOT applied to AI instructions (`systemPromptOverride`),
 * whose guardrail rules legitimately mention `$[Price]` / `[Գին]`.
 */

/** Placeholder starts (case-insensitive, matched on the bracket's inner text). */
const PLACEHOLDER_KEYWORDS: readonly string[] = [
  // English
  'price',
  'e.g',
  'eg.',
  'insert',
  'count',
  'units',
  'list',
  'optional',
  'specify',
  'specialty',
  'speciality',
  'role',
  'city',
  'address',
  'phone',
  'name',
  'amount',
  'number of',
  'add ',
  'enter ',
  'fill',
  // Armenian
  'գին',
  'օրինակ',
  'օր.',
  'նշել',
  'նշեք',
  'քանակ',
  'միավոր',
  'ցանկ',
  'ոչ պարտադիր',
  'մասնագիտացում',
  'քաղաք',
  'տարածք',
  'հասցե',
  'հեռախոս',
  'անուն',
  'անվանում',
  'լրացնել',
];

/** `[Clinic Name]`, `[Salon Name]`, `[Կլինիկայի Անվանում]`, `[Բժշկի անուն]`. */
const NAME_SUFFIXES: readonly string[] = ['name', 'անվանում', 'անվանումը', 'անուն', 'անունը'];

const LETTER = /\p{L}/u;
const ARMENIAN = /\p{Script=Armenian}/u;
const MAX_TOKEN_CHARS = 200;

/** NFC + NBSP / narrow NBSP → space, zero-width characters removed, CRLF → LF. */
export function normalizeKnowledgeText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u202F\u2007]/g, ' ')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
}

function startsWithKeyword(inner: string): boolean {
  const lower = inner.toLocaleLowerCase();
  return PLACEHOLDER_KEYWORDS.some((kw) => {
    if (!lower.startsWith(kw)) return false;
    const next = lower.charAt(kw.length);
    // English keywords end at a word boundary ("Price", "Price," — not "Pricey");
    // Armenian ones match as stems (inflection: «Քաղաքի», «Գինը», «Նշել»).
    return (
      next === '' || !LETTER.test(next) || kw.endsWith(' ') || kw.endsWith('.') || ARMENIAN.test(kw)
    );
  });
}

function endsWithNameSuffix(inner: string): boolean {
  const words = inner
    .toLocaleLowerCase()
    .split(/[\s/]+/u)
    .filter(Boolean);
  const last = words.at(-1);
  return words.length >= 2 && last !== undefined && NAME_SUFFIXES.includes(last);
}

/** True when the inner text of `[...]` is a template placeholder. */
export function isPlaceholderInner(rawInner: string): boolean {
  const inner = rawInner.trim();
  if (inner === '') return true;
  if (/^\d+$/u.test(inner)) return false;
  return startsWithKeyword(inner) || endsWithNameSuffix(inner);
}

interface Token {
  start: number;
  end: number;
}

/** Index of the `]` balancing the `[` at `open` (nesting-aware), or -1. */
function matchingClose(line: string, open: number): number {
  let depth = 0;
  for (let j = open; j < line.length; j += 1) {
    const ch = line.charAt(j);
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/**
 * Placeholder token spans in a (normalized) line, including a leading `$` / `֏`.
 * Nesting-aware: `[օրինակ՝ 2 համար [Գին] դրամ/գիշեր]` is ONE outer token, so
 * stripping or hiding never leaves an inner fragment or a dangling bracket.
 */
function placeholderTokens(line: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < line.length) {
    const open = line.indexOf('[', i);
    if (open === -1) break;
    const currencyPrefixed = open > 0 && (line[open - 1] === '$' || line[open - 1] === '֏');
    const start = currencyPrefixed ? open - 1 : open;
    const close = matchingClose(line, open);
    if (close === -1) {
      // `[Price …` never closed: a placeholder to the end of the line when it starts like one.
      const nextOpen = line.indexOf('[', open + 1);
      const tail = line.slice(open + 1, nextOpen === -1 ? undefined : nextOpen);
      if (currencyPrefixed || startsWithKeyword(tail.trim())) {
        tokens.push({ start, end: line.length });
        break;
      }
      i = open + 1;
      continue;
    }
    const inner = line.slice(open + 1, close);
    const isLink = line.charAt(close + 1) === '(';
    const hasNestedPlaceholder = inner.includes('[') && placeholderTokens(inner).length > 0;
    if (
      currencyPrefixed ||
      hasNestedPlaceholder ||
      (inner.length <= MAX_TOKEN_CHARS &&
        ((!isLink && isPlaceholderInner(inner)) || (isLink && startsWithKeyword(inner.trim()))))
    ) {
      tokens.push({ start, end: close + 1 });
    }
    i = close + 1;
  }
  return tokens;
}

/** Does `text` contain any unfilled template placeholder? (read-time RAG filter). */
export function containsPlaceholder(text: string): boolean {
  return normalizeKnowledgeText(text)
    .split('\n')
    .some((line) => placeholderTokens(line).length > 0);
}

const FREE_WORD = /(^|[^\p{L}])(free(?!\p{L})|անվճար)/iu;

/** `(or $[Price])`, `(կամ [Գին] դրամ)` — any parenthetical holding a placeholder. */
function stripPlaceholderParentheticals(line: string): string {
  return line.replace(/\s*\(([^()]*)\)/gu, (match, inner: string) =>
    placeholderTokens(inner).length > 0 ? '' : match,
  );
}

/** `or $[Price]`, `/ [Գին] դրամ`, `կամ [Գին]` without parentheses. */
function stripAlternativeClauses(line: string): string {
  let out = line;
  for (;;) {
    const tokens = placeholderTokens(out);
    const token = tokens[0];
    if (token === undefined) return out;
    const before = out.slice(0, token.start);
    const after = out.slice(token.end);
    const lead = /\s*(?:\bor\b|կամ|\/)\s*$/iu.exec(before);
    if (lead === null) return out;
    const unit = /^\s*(?:դրամ|AMD|USD|EUR|RUB|֏|\$|€|₽)(?!\p{L})/iu.exec(after);
    out = before.slice(0, lead.index) + after.slice(unit === null ? 0 : unit[0].length);
  }
}

function tidy(line: string): string {
  return line
    .replace(/\(\s*\)/gu, '')
    .replace(/[ \t]{2,}/gu, ' ')
    .replace(/\s+([,.;:։!?])/gu, '$1')
    .replace(/([,;:])(?=[,;:.])/gu, '')
    .replace(/[\s,;:—–-]+$/u, '')
    .trim();
}

export const KB_LINE_STATUSES = [
  'visible',
  'free_stripped',
  'hidden_placeholder',
  'hidden_disabled',
  'hidden_empty',
] as const;
export type KbLineStatus = (typeof KB_LINE_STATUSES)[number];

export interface SanitizedLine {
  /** The line after sanitizing (null when hidden). */
  output: string | null;
  status: KbLineStatus;
}

/** One line → visible / stripped "Free" line / hidden. */
export function sanitizeKnowledgeLine(text: string, enabled = true): SanitizedLine {
  const line = normalizeKnowledgeText(text).replace(/\n+/g, ' ').trim();
  if (line === '') return { output: null, status: 'hidden_empty' };
  if (!enabled) return { output: null, status: 'hidden_disabled' };
  if (placeholderTokens(line).length === 0) return { output: line, status: 'visible' };
  if (!FREE_WORD.test(line)) return { output: null, status: 'hidden_placeholder' };
  const stripped = tidy(stripAlternativeClauses(stripPlaceholderParentheticals(line)));
  if (stripped === '' || placeholderTokens(stripped).length > 0) {
    return { output: null, status: 'hidden_placeholder' };
  }
  return { output: stripped, status: 'free_stripped' };
}

export interface KbSanitizeCounts {
  visible: number;
  freeStripped: number;
  hiddenPlaceholder: number;
  hiddenDisabled: number;
}

export function emptyCounts(): KbSanitizeCounts {
  return { visible: 0, freeStripped: 0, hiddenPlaceholder: 0, hiddenDisabled: 0 };
}

export function countLine(counts: KbSanitizeCounts, status: KbLineStatus): void {
  if (status === 'visible') counts.visible += 1;
  else if (status === 'free_stripped') counts.freeStripped += 1;
  else if (status === 'hidden_placeholder') counts.hiddenPlaceholder += 1;
  else if (status === 'hidden_disabled') counts.hiddenDisabled += 1;
}

export function hiddenTotal(counts: KbSanitizeCounts): number {
  return counts.hiddenPlaceholder + counts.hiddenDisabled;
}

export interface SanitizedText {
  text: string;
  counts: KbSanitizeCounts;
}

/**
 * Free text (PDF / URL / manual uploads): line by line, paragraph breaks kept
 * (runs of blank lines collapse to one).
 */
export function sanitizeKnowledgeText(text: string): SanitizedText {
  const counts = emptyCounts();
  const out: string[] = [];
  for (const raw of normalizeKnowledgeText(text).split('\n')) {
    if (raw.trim() === '') {
      if (out.length > 0 && out.at(-1) !== '') out.push('');
      continue;
    }
    const { output, status } = sanitizeKnowledgeLine(raw);
    countLine(counts, status);
    if (output !== null) out.push(output);
  }
  while (out.at(-1) === '') out.pop();
  return { text: out.join('\n'), counts };
}
