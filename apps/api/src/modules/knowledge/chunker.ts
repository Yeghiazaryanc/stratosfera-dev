/**
 * Pure, deterministic text chunker for RAG indexing.
 *
 * Packs paragraphs (`\n\n`) greedily up to `targetChars`; oversized
 * paragraphs fall back to sentence boundaries (`. ! ? … ։` — incl. the
 * Armenian full stop), then to word boundaries. Consecutive chunks share up
 * to `overlapChars` of trailing context, always cut at a word boundary.
 * Never emits empty chunks and never splits inside a word (except a single
 * "word" longer than `targetChars`, which has to be hard-split).
 */

export interface ChunkOptions {
  /** Soft upper bound per chunk (~400–450 tokens at the default). */
  targetChars?: number;
  overlapChars?: number;
  maxChunks?: number;
}

export const DEFAULT_CHUNK_OPTIONS = {
  targetChars: 1600,
  overlapChars: 240,
  maxChunks: 200,
} as const satisfies Required<ChunkOptions>;

interface Unit {
  text: string;
  /** Joiner placed before this unit when appended to a non-empty chunk. */
  joiner: '\n\n' | ' ';
}

const SENTENCE_BOUNDARY = /(?<=[.!?…։])\s+/u;

function splitWords(text: string, max: number): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/u).filter((w) => w.length > 0)) {
    if (word.length > max) {
      if (current !== '') pieces.push(current);
      current = '';
      const chars = Array.from(word);
      for (let i = 0; i < chars.length; i += max) pieces.push(chars.slice(i, i + max).join(''));
      continue;
    }
    const candidate = current === '' ? word : `${current} ${word}`;
    if (candidate.length > max) {
      pieces.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current !== '') pieces.push(current);
  return pieces;
}

function toUnits(text: string, target: number): Unit[] {
  const units: Unit[] = [];
  const paragraphs = text
    .split(/\n\s*\n/u)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  for (const paragraph of paragraphs) {
    if (paragraph.length <= target) {
      units.push({ text: paragraph, joiner: '\n\n' });
      continue;
    }
    let first = true;
    for (const sentence of paragraph.split(SENTENCE_BOUNDARY)) {
      const trimmed = sentence.trim();
      if (trimmed === '') continue;
      const pieces = trimmed.length <= target ? [trimmed] : splitWords(trimmed, target);
      for (const piece of pieces) {
        units.push({ text: piece, joiner: first ? '\n\n' : ' ' });
        first = false;
      }
    }
  }
  return units;
}

/** Trailing ≤ `max` chars of `text`, starting at a word boundary. */
function overlapTail(text: string, max: number): string {
  if (max <= 0) return '';
  if (text.length <= max) return text;
  const start = text.length - max;
  const boundary = text.slice(start).search(/\s/u);
  if (boundary === -1) return '';
  return text.slice(start + boundary).trim();
}

export function chunkText(text: string, options: ChunkOptions = {}): string[] {
  const target = Math.max(1, options.targetChars ?? DEFAULT_CHUNK_OPTIONS.targetChars);
  const overlap = Math.max(
    0,
    Math.min(options.overlapChars ?? DEFAULT_CHUNK_OPTIONS.overlapChars, Math.floor(target / 2)),
  );
  const maxChunks = Math.max(1, options.maxChunks ?? DEFAULT_CHUNK_OPTIONS.maxChunks);

  const chunks: string[] = [];
  let current = '';
  /** Whether `current` holds anything beyond the carried-over overlap. */
  let hasFresh = false;

  const flush = (): void => {
    if (hasFresh && current.trim() !== '') chunks.push(current.trim());
    hasFresh = false;
  };

  for (const unit of toUnits(text, target)) {
    if (chunks.length >= maxChunks) break;
    const candidate = current === '' ? unit.text : `${current}${unit.joiner}${unit.text}`;
    if (candidate.length <= target) {
      current = candidate;
      hasFresh = true;
      continue;
    }
    const previous = current;
    flush();
    if (chunks.length >= maxChunks) break;
    const tail = overlapTail(previous, overlap);
    current =
      tail !== '' && tail.length + 1 + unit.text.length <= target
        ? `${tail}${unit.joiner}${unit.text}`
        : unit.text;
    hasFresh = true;
  }
  if (chunks.length < maxChunks) flush();
  return chunks;
}

/** Rough token estimate (~4 chars/token) used for `knowledge_chunks.token_count`. */
export function estimateChunkTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}
