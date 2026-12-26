import { createHash, randomUUID } from 'node:crypto';
import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  CONTENT_TYPE_BY_EXT,
  type CreateTextSourceRequest,
  type ImportUrlRequest,
  type KbDocument,
  type KbDocumentResponse,
  KbDocumentSchema,
  type KbPreviewResponse,
  KNOWLEDGE_CHUNK_PREVIEW_LIMIT,
  KNOWLEDGE_MAX_UPLOAD_BYTES,
  KNOWLEDGE_UPLOAD_EXPIRES_SEC,
  type KnowledgeSearchHit,
  type KnowledgeSearchResponse,
  type KnowledgeSourceDetail,
  type KnowledgeSourceDto,
  KnowledgeSourceSchema,
  type KnowledgeSourcePage,
  type ListKnowledgeSourcesQuery,
  type PresignUploadRequest,
  type PresignUploadResponse,
  UPLOAD_CONTENT_TYPES,
  URL_IMPORT_MAX_BYTES,
  type UpdateKbDocumentRequest,
  UploadContentTypeSchema,
  maxUploadBytesFor,
  sanitizeKnowledgeDocument,
  setKbLineEnabled,
} from '@stratosfera/shared';
import { decodeCursor, encodeCursor } from '../../lib/cursor';
import { PARSE_DEADLINE_MS } from '../../lib/file-parsing/limits';
import { FileParseError, type FileParser } from '../../lib/file-parsing/parser-process';
import type { Logger } from '../../lib/logger';
import {
  type ObjectStorage,
  buildKnowledgeKey,
  storageKeyExt,
} from '../../lib/storage/object-storage';
import type { AuthContext } from '../auth/auth-context';
import { EMBEDDING_TIMEOUT_MS, type EmbeddingProvider } from '../ai/embedding-provider';
import { LlmProviderError } from '../ai/llm-provider';
import { writeAudit } from '../shared/audit';
import { toParseAppError } from '../shared/file-parse-errors';
import type { IndexingQueue } from './indexing-queue';
import { type UrlFetcher, UrlImportError } from './url-fetcher';
import { retrieveKnowledge } from './rag-retriever';

type Tx = Prisma.TransactionClient;

const ENQUEUE_FAILED_MESSAGE = 'Indexing could not be started. Please re-index this source.';

export interface KnowledgeServiceDeps {
  storage: ObjectStorage;
  embeddingProvider: EmbeddingProvider;
  indexingQueue: IndexingQueue;
  urlFetcher: UrlFetcher;
  fileParser: FileParser;
  logger: Logger;
}

type FetchedPage = Awaited<ReturnType<UrlFetcher['fetchPage']>>;

const TITLE_MAX_CHARS = 200;

function titleForPage(explicit: string | undefined, pageTitle: string | null, url: string): string {
  const title = explicit ?? pageTitle ?? new URL(url).hostname;
  return Array.from(title).slice(0, TITLE_MAX_CHARS).join('');
}

const sourceInclude = { _count: { select: { chunks: true } } } as const;
type SourceRow = Prisma.KnowledgeSourceGetPayload<{ include: typeof sourceInclude }>;

export function toKnowledgeSourceDto(row: SourceRow): KnowledgeSourceDto {
  return KnowledgeSourceSchema.parse({
    id: row.id,
    title: row.title,
    type: row.type,
    status: row.status,
    errorMessage: row.errorMessage,
    chunkCount: row._count.chunks,
    hasFile: row.storageKey !== null,
    sourceUrl: row.sourceUrl,
    templateKey: row.templateKey,
    locale: row.locale,
    editable: row.document !== null,
    hiddenLineCount: row.hiddenLineCount,
    reindexPending: isReindexPending(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/** A structured document whose latest saved generation is not indexed yet. */
function isReindexPending(row: {
  document: Prisma.JsonValue;
  indexGeneration: number;
  indexedGeneration: number | null;
}): boolean {
  return row.document !== null && (row.indexedGeneration ?? -1) < row.indexGeneration;
}

/** The source's structured document; 409 for sources without one (uploads, URLs). */
function requireDocument(row: SourceRow): KbDocument {
  if (row.document === null) {
    throw new AppError('CONFLICT', 'This knowledge source has no editable document');
  }
  const parsed = KbDocumentSchema.safeParse(row.document);
  if (!parsed.success) {
    throw new AppError('CONFLICT', 'This knowledge document is invalid and cannot be edited');
  }
  return parsed.data;
}

async function findSource(tx: Tx, id: string): Promise<SourceRow> {
  const row = await tx.knowledgeSource.findFirst({ where: { id }, include: sourceInclude });
  if (row === null) throw new AppError('NOT_FOUND', 'Knowledge source not found');
  return row;
}

export function createKnowledgeService(deps: KnowledgeServiceDeps) {
  const { storage, indexingQueue, urlFetcher, fileParser, logger } = deps;

  async function parsePage(
    page: FetchedPage,
    options: { correlationId: string; signal: AbortSignal },
  ) {
    try {
      // The fetcher caps bytes; decoding yields at most one character per byte.
      if (page.text.length > URL_IMPORT_MAX_BYTES) throw new FileParseError('TOO_COMPLEX');
      return await fileParser.parse(
        { task: 'html', contentType: page.contentType, body: page.text },
        { deadlineMs: PARSE_DEADLINE_MS.html, ...options },
      );
    } catch (err: unknown) {
      throw toParseAppError(
        err,
        'url',
        () => 'This page is too large or complex to import. Try another page.',
      );
    }
  }

  /**
   * Enqueues indexing after the DB commit. If Redis is down the source is
   * marked FAILED (so the UI never polls forever) and the client gets 503.
   */
  async function enqueueOrFail(
    tenantId: string,
    sourceId: string,
    correlationId: string,
    generation?: number,
  ) {
    try {
      await indexingQueue.enqueue({
        tenantId,
        sourceId,
        correlationId,
        ...(generation !== undefined && { generation }),
      });
    } catch (err: unknown) {
      logger.error({ err, correlationId, sourceId }, 'failed to enqueue knowledge indexing');
      try {
        // A READY source keeps serving its last good chunks; only the error is recorded.
        await withTenantContext(tenantId, async (tx) => {
          await tx.knowledgeSource.updateMany({
            where: { id: sourceId, status: 'READY' },
            data: { errorMessage: ENQUEUE_FAILED_MESSAGE },
          });
          await tx.knowledgeSource.updateMany({
            where: { id: sourceId, status: { not: 'READY' } },
            data: { status: 'FAILED', errorMessage: ENQUEUE_FAILED_MESSAGE },
          });
        });
      } catch (secondary: unknown) {
        // The client still gets the 503 for the original enqueue failure.
        logger.error(
          { err: secondary, correlationId, sourceId },
          'failed to mark source FAILED after enqueue error',
        );
      }
      throw new AppError('SERVICE_UNAVAILABLE', 'Indexing queue is unavailable. Please retry.', {
        cause: err,
      });
    }
  }

  async function bestEffortDelete(key: string, correlationId: string): Promise<void> {
    try {
      await storage.deleteObject(key);
    } catch (err: unknown) {
      // The DB row is already gone; an orphaned blob is harmless and logged for cleanup.
      logger.warn({ err, correlationId }, 'failed to delete knowledge object from storage');
    }
  }

  /**
   * Saves a new document generation in one TX (optimistic on
   * `expectedGeneration`), then enqueues the re-index after commit. A READY
   * source stays READY — its current chunks keep answering until the worker
   * atomically swaps in the new generation (zero-downtime RAG).
   */
  async function saveDocumentGeneration(
    auth: AuthContext,
    id: string,
    correlationId: string,
    change: {
      expectedGeneration?: number;
      /** New document; omitted → re-index the current one unchanged. */
      next?: (current: KbDocument) => KbDocument;
      action: string;
      metadata?: Record<string, string | number | boolean>;
    },
  ): Promise<KnowledgeSourceDto> {
    const { row, generation } = await withTenantContext(auth.tenantId, async (tx) => {
      const source = await findSource(tx, id);
      const current = requireDocument(source);
      const expected = change.expectedGeneration ?? source.indexGeneration;
      if (expected !== source.indexGeneration) {
        throw new AppError(
          'CONFLICT',
          'This document was changed in another tab or by a teammate. Reload to see the latest version.',
        );
      }
      const document = change.next === undefined ? undefined : change.next(current);
      // Guarded on the generation we read: a concurrent save makes this a no-op.
      const { count } = await tx.knowledgeSource.updateMany({
        where: { id, indexGeneration: expected },
        data: {
          ...(document !== undefined && { document, editedAt: new Date() }),
          indexGeneration: { increment: 1 },
          errorMessage: null,
          ...(source.status !== 'READY' && { status: 'PENDING' }),
        },
      });
      if (count === 0) {
        throw new AppError(
          'CONFLICT',
          'This document was changed in another tab or by a teammate. Reload to see the latest version.',
        );
      }
      await writeAudit(tx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: change.action,
        resourceType: 'knowledge_source',
        resourceId: id,
        metadata: { generation: expected + 1, ...change.metadata },
        correlationId,
      });
      return { row: await findSource(tx, id), generation: expected + 1 };
    });
    await enqueueOrFail(auth.tenantId, id, correlationId, generation);
    return toKnowledgeSourceDto(row);
  }

  return {
    async list(tenantId: string, query: ListKnowledgeSourcesQuery): Promise<KnowledgeSourcePage> {
      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const rows = await withTenantContext(tenantId, (tx) =>
        tx.knowledgeSource.findMany({
          where: {
            ...(query.status !== undefined && { status: query.status }),
            ...(cursor !== null && {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          include: sourceInclude,
        }),
      );
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toKnowledgeSourceDto),
        nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
      };
    },

    async get(tenantId: string, id: string): Promise<KnowledgeSourceDetail> {
      return withTenantContext(tenantId, async (tx) => {
        const source = await findSource(tx, id);
        const chunks = await tx.knowledgeChunk.findMany({
          where: { sourceId: id },
          orderBy: { chunkIndex: 'asc' },
          take: KNOWLEDGE_CHUNK_PREVIEW_LIMIT,
          select: { id: true, chunkIndex: true, content: true, tokenCount: true },
        });
        return { ...toKnowledgeSourceDto(source), chunks };
      });
    },

    /** FAQ / MANUAL text → stored as UTF-8 → indexed asynchronously. */
    async createTextSource(
      auth: AuthContext,
      input: CreateTextSourceRequest,
      correlationId: string,
    ): Promise<KnowledgeSourceDto> {
      const sourceId = randomUUID();
      const storageKey = buildKnowledgeKey(auth.tenantId, sourceId, 'txt');
      await storage.putObject({
        key: storageKey,
        contentType: 'text/plain; charset=utf-8',
        body: Buffer.from(input.content, 'utf8'),
      });
      let row: SourceRow;
      try {
        row = await withTenantContext(auth.tenantId, async (tx) => {
          const created = await tx.knowledgeSource.create({
            data: {
              id: sourceId,
              tenantId: auth.tenantId,
              title: input.title,
              type: input.type,
              status: 'PENDING',
              storageKey,
            },
            include: sourceInclude,
          });
          await writeAudit(tx, {
            tenantId: auth.tenantId,
            actorUserId: auth.userId,
            action: 'knowledge.source.created',
            resourceType: 'knowledge_source',
            resourceId: sourceId,
            metadata: { type: input.type, chars: input.content.length },
            correlationId,
          });
          return created;
        });
      } catch (err: unknown) {
        await bestEffortDelete(storageKey, correlationId);
        throw err;
      }
      await enqueueOrFail(auth.tenantId, sourceId, correlationId);
      return toKnowledgeSourceDto(row);
    },

    /**
     * 1-click website import: SSRF-safe fetch + isolated HTML extraction
     * strictly outside any TX, text snapshot stored like a text source, then the same
     * BullMQ indexing pipeline (chunking, embeddings, dedupe).
     */
    async importUrl(
      auth: AuthContext,
      input: ImportUrlRequest,
      correlationId: string,
      signal: AbortSignal,
    ): Promise<KnowledgeSourceDto> {
      let page: FetchedPage;
      try {
        page = await urlFetcher.fetchPage(input.url);
      } catch (err: unknown) {
        if (err instanceof UrlImportError) {
          logger.info({ correlationId, reason: err.code }, 'url import rejected');
          throw new AppError('VALIDATION_ERROR', err.message, {
            fieldErrors: { url: [err.message] },
            cause: err,
          });
        }
        throw err;
      }
      const extracted = await parsePage(page, { correlationId, signal });
      if (extracted.text.length === 0) {
        const message = 'No readable text was found on this page.';
        throw new AppError('VALIDATION_ERROR', message, { fieldErrors: { url: [message] } });
      }

      const sourceId = randomUUID();
      const storageKey = buildKnowledgeKey(auth.tenantId, sourceId, 'txt');
      const body = Buffer.from(extracted.text, 'utf8');
      const contentHash = createHash('sha256').update(body).digest('hex');
      await storage.putObject({ key: storageKey, contentType: 'text/plain; charset=utf-8', body });
      let row: SourceRow;
      try {
        row = await withTenantContext(auth.tenantId, async (tx) => {
          const created = await tx.knowledgeSource.create({
            data: {
              id: sourceId,
              tenantId: auth.tenantId,
              title: titleForPage(input.title, extracted.title, page.finalUrl),
              type: 'URL',
              status: 'PENDING',
              storageKey,
              sourceUrl: page.finalUrl,
              contentHash,
            },
            include: sourceInclude,
          });
          await writeAudit(tx, {
            tenantId: auth.tenantId,
            actorUserId: auth.userId,
            action: 'knowledge.url_imported',
            resourceType: 'knowledge_source',
            resourceId: sourceId,
            metadata: {
              host: new URL(page.finalUrl).hostname,
              sizeBytes: page.sizeBytes,
              chars: extracted.text.length,
            },
            correlationId,
          });
          return created;
        });
      } catch (err: unknown) {
        await bestEffortDelete(storageKey, correlationId);
        throw err;
      }
      await enqueueOrFail(auth.tenantId, sourceId, correlationId);
      return toKnowledgeSourceDto(row);
    },

    async presignUpload(
      auth: AuthContext,
      input: PresignUploadRequest,
      correlationId: string,
    ): Promise<PresignUploadResponse> {
      const { ext, sourceType } = UPLOAD_CONTENT_TYPES[input.contentType];
      const sourceId = randomUUID();
      const storageKey = buildKnowledgeKey(auth.tenantId, sourceId, ext);
      const row = await withTenantContext(auth.tenantId, async (tx) => {
        const created = await tx.knowledgeSource.create({
          data: {
            id: sourceId,
            tenantId: auth.tenantId,
            title: input.title,
            type: sourceType,
            status: 'PENDING',
            storageKey,
          },
          include: sourceInclude,
        });
        await writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'knowledge.upload.presigned',
          resourceType: 'knowledge_source',
          resourceId: sourceId,
          // Only the extension of the client file name is kept (no PII / paths).
          metadata: {
            type: sourceType,
            contentType: input.contentType,
            sizeBytes: input.sizeBytes,
          },
          correlationId,
        });
        return created;
      });
      const upload = await storage.createPresignedUpload({
        key: storageKey,
        contentType: input.contentType,
        maxBytes: input.sizeBytes,
        expiresInSec: KNOWLEDGE_UPLOAD_EXPIRES_SEC,
      });
      return {
        source: toKnowledgeSourceDto(row),
        upload: {
          url: upload.url,
          method: upload.method,
          headers: upload.headers,
          expiresAt: upload.expiresAt.toISOString(),
        },
      };
    },

    /**
     * The first confirmation was paid for at presign. Confirming a FAILED upload
     * again starts another indexing run, so `chargeRepeat` counts it first.
     */
    async confirmUpload(
      auth: AuthContext,
      id: string,
      correlationId: string,
      chargeRepeat: () => Promise<void>,
    ): Promise<KnowledgeSourceDto> {
      const source = await withTenantContext(auth.tenantId, (tx) => findSource(tx, id));
      if (source.storageKey === null || source.type === 'URL') {
        throw new AppError('CONFLICT', 'This source does not accept file uploads');
      }
      if (source.status === 'INDEXING' || source.status === 'READY') {
        throw new AppError('CONFLICT', 'This upload has already been confirmed');
      }
      if (source.status === 'FAILED') await chargeRepeat();
      const head = await storage.headObject(source.storageKey);
      if (head === null) {
        throw new AppError('CONFLICT', 'The file has not been uploaded yet');
      }
      const ext = storageKeyExt(source.storageKey);
      const expectedType = ext === null ? undefined : CONTENT_TYPE_BY_EXT[ext];
      const declared = UploadContentTypeSchema.safeParse(expectedType);
      const maxBytes = declared.success
        ? maxUploadBytesFor(declared.data)
        : KNOWLEDGE_MAX_UPLOAD_BYTES;
      if (head.sizeBytes > maxBytes) {
        throw new AppError(
          'VALIDATION_ERROR',
          maxBytes < KNOWLEDGE_MAX_UPLOAD_BYTES
            ? 'Spreadsheets must be 2 MB or smaller'
            : 'File is larger than 10 MB',
        );
      }
      const actualType = head.contentType?.split(';')[0]?.trim().toLowerCase() ?? null;
      if (actualType !== null && expectedType !== undefined && actualType !== expectedType) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Uploaded file type does not match the declared type',
        );
      }
      const row = await withTenantContext(auth.tenantId, async (tx) => {
        const { count } = await tx.knowledgeSource.updateMany({
          where: { id, status: { in: ['PENDING', 'FAILED'] } },
          data: { status: 'PENDING', errorMessage: null },
        });
        if (count === 0) throw new AppError('CONFLICT', 'This upload has already been confirmed');
        await writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'knowledge.upload.confirmed',
          resourceType: 'knowledge_source',
          resourceId: id,
          metadata: { sizeBytes: head.sizeBytes },
          correlationId,
        });
        return findSource(tx, id);
      });
      await enqueueOrFail(auth.tenantId, id, correlationId);
      return toKnowledgeSourceDto(row);
    },

    async reindex(
      auth: AuthContext,
      id: string,
      correlationId: string,
    ): Promise<KnowledgeSourceDto> {
      const isDocument = await withTenantContext(auth.tenantId, async (tx) => {
        const source = await findSource(tx, id);
        return source.document !== null;
      });
      if (isDocument) {
        return saveDocumentGeneration(auth, id, correlationId, {
          action: 'knowledge.source.reindexed',
        });
      }
      const row = await withTenantContext(auth.tenantId, async (tx) => {
        const source = await findSource(tx, id);
        if (source.storageKey === null) {
          throw new AppError('CONFLICT', 'This source has no stored file to re-index');
        }
        const { count } = await tx.knowledgeSource.updateMany({
          where: { id, status: { not: 'INDEXING' } },
          data: { status: 'PENDING', errorMessage: null },
        });
        if (count === 0) throw new AppError('CONFLICT', 'This source is already being indexed');
        await writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'knowledge.source.reindexed',
          resourceType: 'knowledge_source',
          resourceId: id,
          correlationId,
        });
        return findSource(tx, id);
      });
      await enqueueOrFail(auth.tenantId, id, correlationId);
      return toKnowledgeSourceDto(row);
    },

    async remove(auth: AuthContext, id: string, correlationId: string): Promise<void> {
      const storageKey = await withTenantContext(auth.tenantId, async (tx) => {
        const source = await findSource(tx, id);
        // Chunks cascade via FK.
        await tx.knowledgeSource.delete({ where: { id } });
        await writeAudit(tx, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'knowledge.source.deleted',
          resourceType: 'knowledge_source',
          resourceId: id,
          metadata: { type: source.type },
          correlationId,
        });
        return source.storageKey;
      });
      if (storageKey !== null) await bestEffortDelete(storageKey, correlationId);
    },

    async getDocument(tenantId: string, id: string): Promise<KbDocumentResponse> {
      return withTenantContext(tenantId, async (tx) => {
        const source = await findSource(tx, id);
        return {
          sourceId: source.id,
          templateKey: toKnowledgeSourceDto(source).templateKey,
          locale: toKnowledgeSourceDto(source).locale,
          document: requireDocument(source),
          generation: source.indexGeneration,
          editedAt: source.editedAt?.toISOString() ?? null,
        };
      });
    },

    /** Full document save (owner edits); optimistic on `expectedGeneration`. */
    async updateDocument(
      auth: AuthContext,
      id: string,
      input: UpdateKbDocumentRequest,
      correlationId: string,
    ): Promise<KnowledgeSourceDto> {
      const rendered = sanitizeKnowledgeDocument(input.document);
      return saveDocumentGeneration(auth, id, correlationId, {
        expectedGeneration: input.expectedGeneration,
        next: () => input.document,
        action: 'knowledge.document.updated',
        metadata: {
          visibleLines: rendered.counts.visible + rendered.counts.freeStripped,
          hiddenLines: rendered.hiddenCount,
        },
      });
    },

    /** Enable / disable one promotional line. */
    async toggleLine(
      auth: AuthContext,
      id: string,
      lineId: string,
      enabled: boolean,
      correlationId: string,
    ): Promise<KnowledgeSourceDto> {
      return saveDocumentGeneration(auth, id, correlationId, {
        next: (current) => {
          const next = setKbLineEnabled(current, lineId, enabled);
          if (next === null) throw new AppError('NOT_FOUND', 'Promotional line not found');
          return next;
        },
        action: 'knowledge.document.line_toggled',
        metadata: { lineId, enabled },
      });
    },

    /** "What the AI reads": the sanitized text of the saved document generation. */
    async preview(tenantId: string, id: string): Promise<KbPreviewResponse> {
      return withTenantContext(tenantId, async (tx) => {
        const source = await findSource(tx, id);
        const rendered = sanitizeKnowledgeDocument(requireDocument(source));
        return {
          sourceId: source.id,
          text: rendered.text,
          sections: rendered.sections,
          counts: rendered.counts,
          hiddenCount: rendered.hiddenCount,
          generation: source.indexGeneration,
          upToDate: source.status === 'READY' && !isReindexPending(source),
        };
      });
    },

    async search(tenantId: string, query: string, topN: number): Promise<KnowledgeSearchResponse> {
      const started = performance.now();
      let items: KnowledgeSearchHit[];
      try {
        items = await retrieveKnowledge(tenantId, query, {
          embeddingProvider: deps.embeddingProvider,
          topN,
          signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
        });
      } catch (err: unknown) {
        if (err instanceof LlmProviderError) {
          throw new AppError('AI_PROVIDER_ERROR', 'The embedding provider failed. Please retry.', {
            cause: err,
          });
        }
        throw err;
      }
      return { items, tookMs: Math.round(performance.now() - started) };
    },
  };
}

export type KnowledgeService = ReturnType<typeof createKnowledgeService>;
