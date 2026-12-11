import { describe, expect, it } from 'vitest';
import { KNOWLEDGE_EMBEDDING_DIMENSIONS } from '../knowledge';
import { hashEmbedding, toPgVectorLiteral } from '../knowledge-embedding';

const cos = (a: readonly number[], b: readonly number[]) =>
  a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);

describe('hashEmbedding', () => {
  it('is deterministic, 1536-dim and L2-normalised', () => {
    const a = hashEmbedding('Free parking behind the studio');
    expect(a).toEqual(hashEmbedding('Free parking behind the studio'));
    expect(a).toHaveLength(KNOWLEDGE_EMBEDDING_DIMENSIONS);
    expect(Math.sqrt(cos(a, a))).toBeCloseTo(1, 10);
  });

  it('returns a unit vector for symbol-only input', () => {
    const v = hashEmbedding('?!…');
    expect(Math.sqrt(cos(v, v))).toBeCloseTo(1, 10);
  });

  it.each([
    ['where can I park?', 'Free parking is available behind the studio.'],
    ['կայանատեղի կա՞', 'Անվճար կայանատեղի կա ստուդիայի հետևում։'],
    ['где парковка?', 'Бесплатная парковка есть за студией.'],
    ['kayanatexi ka?', 'Անվճար կայանատեղի կա ստուդիայի հետևում։'],
  ])('ranks related text above unrelated (%s)', (query, related) => {
    const q = hashEmbedding(query);
    const unrelated = hashEmbedding('Hair coloring requires a patch test 48 hours before.');
    expect(cos(q, hashEmbedding(related))).toBeGreaterThan(cos(q, unrelated) + 0.05);
  });
});

describe('toPgVectorLiteral', () => {
  it('serialises finite vectors and rejects NaN', () => {
    expect(toPgVectorLiteral([0.5, -1, 0])).toBe('[0.5,-1,0]');
    expect(() => toPgVectorLiteral([Number.NaN])).toThrow();
  });
});
