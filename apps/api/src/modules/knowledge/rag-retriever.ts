import { withTenantContext } from '@stratosfera/db';
import {
  type KnowledgeMatchType,
  type KnowledgeSearchHit,
  containsPlaceholder,
  toPgVectorLiteral,
} from '@stratosfera/shared';
import type { EmbeddingProvider } from '../ai/embedding-provider';

/** Candidates fetched per signal before fusion. */
export const RAG_CANDIDATES_PER_SIGNAL = 15;
/** pg_trgm whole-string similarity floor (GIN `%` operator threshold). */
export const TRIGRAM_SIMILARITY_THRESHOLD = 0.08;
/**
 * pg_trgm word-similarity floor (GIN `<%` operator threshold). Whole-string
 * similarity of a short question against a ~1600-char chunk is tiny even when
 * the chunk contains the answer, so a match on either metric qualifies.
 */
export const TRIGRAM_WORD_SIMILARITY_THRESHOLD = 0.45;
export const RRF_K = 60;

export interface RetrievedChunk {
  id: string;
  sourceId: string;
  sourceTitle: string;
  chunkIndex: number;
  content: string;
}

export interface RrfOptions {
  k?: number;
  topN?: number;
  /** Drop fused results below this RRF score. */
  minScore?: number;
}

/**
 * Reciprocal Rank Fusion: score(d) = Σ 1 / (k + rank_i(d)), rank 1-based.
 * Chunks found by both signals get both contributions and so outrank
 * single-signal hits at similar positions. Pure and deterministic (ties are
 * broken by best rank, then id).
 */
export function reciprocalRankFusion<T extends { id: string }>(
  vectorHits: readonly T[],
  trigramHits: readonly T[],
  opts: RrfOptions = {},
): (T & { score: number; matchType: KnowledgeMatchType })[] {
  const k = opts.k ?? RRF_K;
  const topN = opts.topN ?? 5;
  const minScore = opts.minScore ?? 0;

  const fused = new Map<
    string,
    { item: T; score: number; vector: boolean; trigram: boolean; bestRank: number }
  >();
  const accumulate = (hits: readonly T[], signal: 'vector' | 'trigram'): void => {
    hits.forEach((item, i) => {
      const rank = i + 1;
      const entry = fused.get(item.id) ?? {
        item,
        score: 0,
        vector: false,
        trigram: false,
        bestRank: rank,
      };
      // A duplicate id within one list only counts once (its best rank).
      if (entry[signal]) return;
      entry.score += 1 / (k + rank);
      entry[signal] = true;
      entry.bestRank = Math.min(entry.bestRank, rank);
      fused.set(item.id, entry);
    });
  };
  accumulate(vectorHits, 'vector');
  accumulate(trigramHits, 'trigram');

  return [...fused.values()]
    .filter((e) => e.score >= minScore)
    .sort(
      (a, b) => b.score - a.score || a.bestRank - b.bestRank || a.item.id.localeCompare(b.item.id),
    )
    .slice(0, topN)
    .map((e) => ({
      ...e.item,
      score: e.score,
      matchType: e.vector && e.trigram ? 'hybrid' : e.vector ? 'vector' : 'trigram',
    }));
}

interface ChunkRow {
  id: string;
  source_id: string;
  source_title: string;
  chunk_index: number;
  content: string;
}

function toChunk(row: ChunkRow): RetrievedChunk {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceTitle: row.source_title,
    chunkIndex: row.chunk_index,
    content: row.content,
  };
}

export interface RetrieveOptions {
  embeddingProvider: EmbeddingProvider;
  topN?: number;
  signal: AbortSignal;
}

/**
 * Hybrid retrieval (pgvector HNSW cosine + pg_trgm GIN) fused with RRF.
 * The query embedding is computed outside any transaction; both SQL queries
 * run in one short RLS-scoped transaction and also filter on tenant_id
 * explicitly (defence in depth + index selectivity).
 */
export async function retrieveKnowledge(
  tenantId: string,
  query: string,
  options: RetrieveOptions,
): Promise<KnowledgeSearchHit[]> {
  const trimmed = query.trim();
  if (trimmed === '') return [];
  const { embeddings } = await options.embeddingProvider.embed([trimmed], options.signal);
  const queryVector = embeddings[0];
  if (queryVector === undefined) throw new Error('Embedding provider returned no vector');
  const vectorLiteral = toPgVectorLiteral(queryVector);

  const { vectorRows, trigramRows } = await withTenantContext(tenantId, async (tx) => {
    const vectorRows = await tx.$queryRaw<ChunkRow[]>`
      SELECT c.id::text AS id, c.source_id::text AS source_id, s.title AS source_title,
             c.chunk_index, c.content
      FROM knowledge_chunks c
      JOIN knowledge_sources s ON s.id = c.source_id
      WHERE c.tenant_id = ${tenantId}::uuid
        AND s.tenant_id = ${tenantId}::uuid
        AND s.status = 'READY'
        AND c.embedding IS NOT NULL
        AND 1 - (c.embedding <=> ${vectorLiteral}::vector(1536)) >= ${options.embeddingProvider.minRelevantSimilarity}
      ORDER BY c.embedding <=> ${vectorLiteral}::vector(1536) ASC
      LIMIT ${RAG_CANDIDATES_PER_SIGNAL}`;

    // Transaction-local thresholds for the GIN-indexable `%` / `<%` operators.
    await tx.$executeRaw`SELECT set_config('pg_trgm.similarity_threshold', ${String(TRIGRAM_SIMILARITY_THRESHOLD)}, true),
                                set_config('pg_trgm.word_similarity_threshold', ${String(TRIGRAM_WORD_SIMILARITY_THRESHOLD)}, true)`;
    const trigramRows = await tx.$queryRaw<ChunkRow[]>`
      SELECT c.id::text AS id, c.source_id::text AS source_id, s.title AS source_title,
             c.chunk_index, c.content
      FROM knowledge_chunks c
      JOIN knowledge_sources s ON s.id = c.source_id
      WHERE c.tenant_id = ${tenantId}::uuid
        AND s.tenant_id = ${tenantId}::uuid
        AND s.status = 'READY'
        AND (c.content % ${trimmed} OR ${trimmed} <% c.content)
      ORDER BY GREATEST(similarity(c.content, ${trimmed}), word_similarity(${trimmed}, c.content)) DESC, c.id
      LIMIT ${RAG_CANDIDATES_PER_SIGNAL}`;
    return { vectorRows, trigramRows };
  });

  // Defence in depth: chunks indexed before the KB sanitizer existed (or by any
  // future path that bypasses it) must never put a raw template placeholder
  // in front of the AI.
  const safe = (rows: readonly ChunkRow[]) =>
    rows.filter((row) => !containsPlaceholder(row.content)).map(toChunk);
  return reciprocalRankFusion(safe(vectorRows), safe(trigramRows), {
    topN: options.topN ?? 5,
  });
}
