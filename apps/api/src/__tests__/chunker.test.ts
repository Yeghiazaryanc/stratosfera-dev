import { describe, expect, it } from 'vitest';
import { DEFAULT_CHUNK_OPTIONS, chunkText } from '../modules/knowledge/chunker';

const HY =
  'Մեր ստուդիան գտնվում է Աբովյան փողոցում։ Անվճար կայանատեղի կա շենքի հետևում։ Խնդրում ենք ժամանել 10 րոպե շուտ։';
const RU =
  'Наша студия находится на улице Абовяна. Бесплатная парковка есть за зданием. Пожалуйста, приходите за 10 минут.';
const EN =
  'Our studio is on Abovyan street. Free parking is available behind the building. Please arrive 10 minutes early.';

function words(text: string): string[] {
  return text.split(/\s+/u).filter((w) => w.length > 0);
}

describe('chunkText', () => {
  it('returns [] for empty / whitespace-only input', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('  \n\n \t ')).toEqual([]);
  });

  it('keeps short input as a single trimmed chunk', () => {
    expect(chunkText(`  ${EN}  `)).toEqual([EN]);
  });

  it.each([
    ['hy', HY],
    ['ru', RU],
    ['en', EN],
  ])('splits long %s text on sentence boundaries without breaking words', (_lang, sentence) => {
    const text = Array.from({ length: 40 }, () => sentence).join(' ');
    const chunks = chunkText(text, { targetChars: 300, overlapChars: 60 });
    expect(chunks.length).toBeGreaterThan(1);
    const vocabulary = new Set(words(sentence));
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(300);
      expect(chunk.trim()).toBe(chunk);
      expect(chunk).not.toBe('');
      // Every token is a whole word from the source (no mid-word splits).
      for (const w of words(chunk)) expect(vocabulary.has(w)).toBe(true);
    }
  });

  it('preserves Armenian script and punctuation exactly', () => {
    const [chunk] = chunkText(HY);
    expect(chunk).toBe(HY);
    expect(chunk).toMatch(/[԰-֏]/u);
    expect(chunk).toContain('։');
  });

  it('prefers paragraph boundaries', () => {
    const p1 = 'A'.repeat(10) + ' first paragraph.';
    const p2 = 'Second paragraph here.';
    const chunks = chunkText(`${p1}\n\n${p2}`, { targetChars: 30, overlapChars: 0 });
    expect(chunks).toEqual([p1, p2]);
  });

  it('carries overlapping context between consecutive chunks', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${String(i)} is here.`).join(
      ' ',
    );
    const chunks = chunkText(text, { targetChars: 200, overlapChars: 60 });
    expect(chunks.length).toBeGreaterThan(2);
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1] ?? '';
      const head = (chunks[i] ?? '').slice(0, 20);
      expect(prev.includes(head)).toBe(true);
    }
  });

  it('caps the number of chunks', () => {
    const text = Array.from({ length: 500 }, () => EN).join('\n\n');
    expect(chunkText(text, { targetChars: 120, overlapChars: 0, maxChunks: 7 })).toHaveLength(7);
    expect(chunkText(text).length).toBeLessThanOrEqual(DEFAULT_CHUNK_OPTIONS.maxChunks);
  });

  it('hard-splits only a single token longer than the target', () => {
    const chunks = chunkText(`short ${'x'.repeat(250)} tail`, {
      targetChars: 100,
      overlapChars: 0,
    });
    expect(chunks.every((c) => c.length <= 100 && c.length > 0)).toBe(true);
    expect(chunks.join('')).toContain('x'.repeat(50));
  });

  it('is deterministic', () => {
    const text = Array.from({ length: 50 }, () => RU).join(' ');
    expect(chunkText(text)).toEqual(chunkText(text));
  });
});
