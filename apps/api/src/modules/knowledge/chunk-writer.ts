import { randomUUID } from 'node:crypto';
import { Prisma } from '@stratosfera/db';
import { toPgVectorLiteral } from '@stratosfera/shared';
import { estimateChunkTokens } from './chunker';

/** Rows per INSERT statement (keeps each vector statement small). */
export const CHUNK_INSERT_BATCH_SIZE = 50;

export interface ChunkRowsInput {
  tenantId: string;
  sourceId: string;
  chunks: readonly string[];
  embeddings: readonly (readonly number[])[];
}

/**
 * Inserts pre-embedded chunks in batched, parameterized statements. Must run
 * inside the caller's `withTenantContext` transaction (RLS).
 */
export async function insertChunkRows(
  tx: Prisma.TransactionClient,
  input: ChunkRowsInput,
): Promise<number> {
  const { tenantId, sourceId, chunks, embeddings } = input;
  if (embeddings.length !== chunks.length) {
    throw new Error('chunk/embedding count mismatch');
  }
  for (let start = 0; start < chunks.length; start += CHUNK_INSERT_BATCH_SIZE) {
    const rows = chunks.slice(start, start + CHUNK_INSERT_BATCH_SIZE).map((content, offset) => {
      const index = start + offset;
      const vector = embeddings[index];
      if (vector === undefined) throw new Error('missing embedding for chunk');
      return Prisma.sql`(${randomUUID()}::uuid, ${tenantId}::uuid, ${sourceId}::uuid, ${index}, ${content}, ${estimateChunkTokens(content)}, ${toPgVectorLiteral(vector)}::vector(1536))`;
    });
    await tx.$executeRaw`
      INSERT INTO knowledge_chunks (id, tenant_id, source_id, chunk_index, content, token_count, embedding)
      VALUES ${Prisma.join(rows)}`;
  }
  return chunks.length;
}
