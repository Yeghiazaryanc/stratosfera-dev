import { describe, expect, it } from 'vitest';
import { reciprocalRankFusion } from '../modules/knowledge/rag-retriever';

const hit = (id: string) => ({ id });

describe('reciprocalRankFusion', () => {
  it('ranks a chunk found by both signals above single-signal hits', () => {
    const vector = [hit('a'), hit('both'), hit('c')];
    const trigram = [hit('d'), hit('both'), hit('e')];
    const fused = reciprocalRankFusion(vector, trigram, { k: 60, topN: 5 });
    expect(fused[0]?.id).toBe('both');
    expect(fused[0]?.matchType).toBe('hybrid');
    expect(fused[0]?.score).toBeCloseTo(2 / 62, 10);
  });

  it('labels single-signal matches and orders by rank', () => {
    const fused = reciprocalRankFusion([hit('v1'), hit('v2')], [hit('t1')], { topN: 5 });
    expect(fused.map((f) => [f.id, f.matchType])).toEqual([
      ['t1', 'trigram'],
      ['v1', 'vector'],
      ['v2', 'vector'],
    ]);
  });

  it('respects topN and minScore', () => {
    const vector = Array.from({ length: 10 }, (_, i) => hit(`v${String(i)}`));
    expect(reciprocalRankFusion(vector, [], { topN: 3 })).toHaveLength(3);
    const strict = reciprocalRankFusion(vector, [], { topN: 10, minScore: 1 / 62 });
    expect(strict.map((f) => f.id)).toEqual(['v0', 'v1']);
  });

  it('counts a duplicate id within one list once', () => {
    const fused = reciprocalRankFusion([hit('x'), hit('x')], [], { k: 60 });
    expect(fused).toHaveLength(1);
    expect(fused[0]?.score).toBeCloseTo(1 / 61, 10);
  });

  it('returns [] when both lists are empty', () => {
    expect(reciprocalRankFusion([], [])).toEqual([]);
  });
});
