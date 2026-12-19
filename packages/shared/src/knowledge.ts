import { z } from 'zod';
import { KbDocumentSchema, KbLineKindSchema } from './kb-document';
import { KB_LINE_STATUSES } from './kb-sanitizer';
import { CursorPaginationQuerySchema, cursorPageSchema } from './pagination';
import { CatalogLocaleSchema, IndustryKeySchema } from './template-catalog/keys';

/** Hard ceiling for any knowledge file (upload, storage read, worker download). */
export const KNOWLEDGE_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Max characters for a FAQ / MANUAL text entry. */
export const KNOWLEDGE_TEXT_MAX_CHARS = 100_000;
/** Lifetime of a presigned upload URL. */
export const KNOWLEDGE_UPLOAD_EXPIRES_SEC = 5 * 60;
export const KNOWLEDGE_EMBEDDING_DIMENSIONS = 1536;
export const KNOWLEDGE_SEARCH_MAX_TOP_N = 10;
export const KNOWLEDGE_CHUNK_PREVIEW_LIMIT = 50;
export const KNOWLEDGE_SEARCH_QUERY_MAX_CHARS = 500;
/** `.csv` / `.xlsx` price lists are smaller than documents. */
export const SPREADSHEET_MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
/** Max data rows rendered into a knowledge source from one spreadsheet. */
export const KB_SPREADSHEET_MAX_ROWS = 500;
/** URL import: response body ceiling, extracted-text ceiling, timeout and redirect hops. */
export const URL_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const URL_IMPORT_MAX_TEXT_CHARS = 200_000;
export const URL_IMPORT_TIMEOUT_MS = 10_000;
export const URL_IMPORT_MAX_REDIRECTS = 3;

export const KNOWLEDGE_INDEXING_QUEUE = 'knowledge-indexing';
export const KNOWLEDGE_INDEXING_DLQ = 'knowledge-indexing-dlq';

export const KnowledgeSourceTypeSchema = z.enum([
  'FAQ',
  'PDF',
  'DOCX',
  'URL',
  'MANUAL',
  'SPREADSHEET',
]);
export type KnowledgeSourceType = z.infer<typeof KnowledgeSourceTypeSchema>;

export const IndexingStatusSchema = z.enum(['PENDING', 'INDEXING', 'READY', 'FAILED']);
export type IndexingStatus = z.infer<typeof IndexingStatusSchema>;

/** Statuses during which the UI keeps polling. */
export const IN_PROGRESS_INDEXING_STATUSES: readonly IndexingStatus[] = ['PENDING', 'INDEXING'];

/** Uploadable file content types → stored extension + source type. */
export const UPLOAD_CONTENT_TYPES = {
  'application/pdf': { ext: 'pdf', sourceType: 'PDF' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    ext: 'docx',
    sourceType: 'DOCX',
  },
  'text/plain': { ext: 'txt', sourceType: 'MANUAL' },
  'text/markdown': { ext: 'md', sourceType: 'MANUAL' },
  'text/csv': { ext: 'csv', sourceType: 'SPREADSHEET' },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    ext: 'xlsx',
    sourceType: 'SPREADSHEET',
  },
} as const satisfies Readonly<
  Record<string, { ext: string; sourceType: Exclude<KnowledgeSourceType, 'URL' | 'FAQ'> }>
>;

export type UploadContentType = keyof typeof UPLOAD_CONTENT_TYPES;
export const UploadContentTypeSchema = z.enum([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export const SPREADSHEET_CONTENT_TYPES: readonly UploadContentType[] = [
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

/** Per-type upload ceiling (spreadsheets are capped lower than documents). */
export function maxUploadBytesFor(contentType: UploadContentType): number {
  return SPREADSHEET_CONTENT_TYPES.includes(contentType)
    ? SPREADSHEET_MAX_UPLOAD_BYTES
    : KNOWLEDGE_MAX_UPLOAD_BYTES;
}

export type KnowledgeFileKind = 'pdf' | 'docx' | 'text' | 'csv' | 'xlsx';

/** Extension of a server-generated storage key → declared file kind. */
export const FILE_KIND_BY_EXT: Readonly<Record<string, KnowledgeFileKind>> = {
  pdf: 'pdf',
  docx: 'docx',
  txt: 'text',
  md: 'text',
  csv: 'csv',
  xlsx: 'xlsx',
};

export const CONTENT_TYPE_BY_EXT: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const TitleSchema = z
  .string()
  .trim()
  .min(1, { error: 'Enter a title' })
  .max(200, { error: 'Maximum 200 characters' });

export const KnowledgeSourceSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  type: KnowledgeSourceTypeSchema,
  status: IndexingStatusSchema,
  errorMessage: z.string().nullable(),
  chunkCount: z.number().int(),
  hasFile: z.boolean(),
  /** Origin page of a `URL` source (null otherwise). */
  sourceUrl: z.string().nullable(),
  /** Industry template this source was seeded from (null for owner uploads). */
  templateKey: IndustryKeySchema.nullable(),
  /** Content language of a template source (strictly one). */
  locale: CatalogLocaleSchema.nullable(),
  /** Has a structured document editable line by line (template sources). */
  editable: z.boolean(),
  /** Lines withheld from the AI (unfilled placeholders, disabled promotions). */
  hiddenLineCount: z.number().int().min(0),
  /** True while a saved edit is still being re-indexed (the old chunks keep serving). */
  reindexPending: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KnowledgeSourceDto = z.infer<typeof KnowledgeSourceSchema>;

export const KnowledgeSourcePageSchema = cursorPageSchema(KnowledgeSourceSchema);
export type KnowledgeSourcePage = z.infer<typeof KnowledgeSourcePageSchema>;

export const ListKnowledgeSourcesQuerySchema = CursorPaginationQuerySchema.extend({
  status: IndexingStatusSchema.optional(),
});
export type ListKnowledgeSourcesQuery = z.infer<typeof ListKnowledgeSourcesQuerySchema>;

export const KnowledgeChunkPreviewSchema = z.object({
  id: z.uuid(),
  chunkIndex: z.number().int(),
  content: z.string(),
  tokenCount: z.number().int(),
});
export type KnowledgeChunkPreview = z.infer<typeof KnowledgeChunkPreviewSchema>;

export const KnowledgeSourceDetailSchema = KnowledgeSourceSchema.extend({
  chunks: z.array(KnowledgeChunkPreviewSchema),
});
export type KnowledgeSourceDetail = z.infer<typeof KnowledgeSourceDetailSchema>;

export const CreateTextSourceRequestSchema = z.object({
  title: TitleSchema,
  type: z.enum(['FAQ', 'MANUAL']),
  content: z
    .string()
    .trim()
    .min(1, { error: 'Enter some content' })
    .max(KNOWLEDGE_TEXT_MAX_CHARS, {
      error: `Maximum ${String(KNOWLEDGE_TEXT_MAX_CHARS)} characters`,
    }),
});
export type CreateTextSourceRequest = z.infer<typeof CreateTextSourceRequestSchema>;

export const PresignUploadRequestSchema = z
  .object({
    title: TitleSchema,
    fileName: z.string().trim().min(1).max(255),
    contentType: UploadContentTypeSchema,
    sizeBytes: z
      .number()
      .int()
      .min(1, { error: 'File is empty' })
      .max(KNOWLEDGE_MAX_UPLOAD_BYTES, { error: 'File is larger than 10 MB' }),
  })
  .superRefine((value, ctx) => {
    if (value.sizeBytes > maxUploadBytesFor(value.contentType)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sizeBytes'],
        message: 'Spreadsheets must be 2 MB or smaller',
      });
    }
  });
export type PresignUploadRequest = z.infer<typeof PresignUploadRequestSchema>;

export const PresignedUploadSchema = z.object({
  /** Absolute (S3/R2) or same-origin relative (local dev) URL. */
  url: z.string().min(1),
  method: z.literal('PUT'),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.string(),
});
export type PresignedUpload = z.infer<typeof PresignedUploadSchema>;

export const PresignUploadResponseSchema = z.object({
  source: KnowledgeSourceSchema,
  upload: PresignedUploadSchema,
});
export type PresignUploadResponse = z.infer<typeof PresignUploadResponseSchema>;

/**
 * Public web page link: must parse as a URL whose protocol is exactly `http:`
 * or `https:`. Network-level SSRF checks (DNS, private ranges, redirects)
 * happen server-side in the URL fetcher.
 */
export const ImportUrlRequestSchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, { error: 'Enter a website address' })
    .max(2048, { error: 'Maximum 2048 characters' })
    .refine(
      (value) => {
        if (!URL.canParse(value)) return false;
        const { protocol } = new URL(value);
        return protocol === 'http:' || protocol === 'https:';
      },
      { error: 'Enter a valid http(s) link' },
    ),
  title: TitleSchema.optional(),
});
export type ImportUrlRequest = z.infer<typeof ImportUrlRequestSchema>;

export const KnowledgeMatchTypeSchema = z.enum(['vector', 'trigram', 'hybrid']);
export type KnowledgeMatchType = z.infer<typeof KnowledgeMatchTypeSchema>;

export const KnowledgeSearchRequestSchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, { error: 'Enter a question' })
    .max(KNOWLEDGE_SEARCH_QUERY_MAX_CHARS),
  topN: z.number().int().min(1).max(KNOWLEDGE_SEARCH_MAX_TOP_N).default(5),
});
export type KnowledgeSearchRequest = z.input<typeof KnowledgeSearchRequestSchema>;

export const KnowledgeSearchHitSchema = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  sourceTitle: z.string(),
  chunkIndex: z.number().int(),
  content: z.string(),
  score: z.number(),
  matchType: KnowledgeMatchTypeSchema,
});
export type KnowledgeSearchHit = z.infer<typeof KnowledgeSearchHitSchema>;

export const KnowledgeSearchResponseSchema = z.object({
  items: z.array(KnowledgeSearchHitSchema),
  tookMs: z.number().int(),
});
export type KnowledgeSearchResponse = z.infer<typeof KnowledgeSearchResponseSchema>;

export const KnowledgeCitationSchema = z.object({
  sourceId: z.uuid(),
  sourceTitle: z.string(),
  chunkIndex: z.number().int(),
  score: z.number(),
  snippet: z.string(),
});
export type KnowledgeCitation = z.infer<typeof KnowledgeCitationSchema>;

/** BullMQ job payload — validated again inside the worker. */
export const IndexingJobPayloadSchema = z.object({
  tenantId: z.uuid(),
  sourceId: z.uuid(),
  correlationId: z.string().min(1).max(128),
  /**
   * `index_generation` the job was enqueued for (structured documents). A job
   * whose generation is no longer current is skipped: a newer edit owns the swap.
   */
  generation: z.number().int().min(0).optional(),
});
export type IndexingJobPayload = z.infer<typeof IndexingJobPayloadSchema>;

// ------------------------------------------------------------------
// Structured template knowledge documents (line-level edit + preview)
// ------------------------------------------------------------------

export const KbDocumentResponseSchema = z.object({
  sourceId: z.uuid(),
  templateKey: IndustryKeySchema.nullable(),
  locale: CatalogLocaleSchema.nullable(),
  document: KbDocumentSchema,
  /** Pass back as `expectedGeneration` when saving (optimistic concurrency). */
  generation: z.number().int().min(0),
  editedAt: z.string().nullable(),
});
export type KbDocumentResponse = z.infer<typeof KbDocumentResponseSchema>;

export const UpdateKbDocumentRequestSchema = z.object({
  document: KbDocumentSchema,
  expectedGeneration: z.number().int().min(0),
});
export type UpdateKbDocumentRequest = z.infer<typeof UpdateKbDocumentRequestSchema>;

export const KbLineParamsSchema = z.object({
  id: z.uuid(),
  lineId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
});

export const ToggleKbLineRequestSchema = z.object({ enabled: z.boolean() });
export type ToggleKbLineRequest = z.infer<typeof ToggleKbLineRequestSchema>;

export const KbLineStatusSchema = z.enum(KB_LINE_STATUSES);

export const KbPreviewLineSchema = z.object({
  id: z.string(),
  kind: KbLineKindSchema,
  enabled: z.boolean(),
  original: z.string(),
  /** What the AI reads for this line (null when hidden). */
  output: z.string().nullable(),
  status: KbLineStatusSchema,
});

export const KbPreviewSectionSchema = z.object({
  id: z.string(),
  heading: z.string().nullable(),
  lines: z.array(KbPreviewLineSchema),
});

export const KbSanitizeCountsSchema = z.object({
  visible: z.number().int().min(0),
  freeStripped: z.number().int().min(0),
  hiddenPlaceholder: z.number().int().min(0),
  hiddenDisabled: z.number().int().min(0),
});

export const KbPreviewResponseSchema = z.object({
  sourceId: z.uuid(),
  /** Exactly the text that is (or will be, once re-indexed) chunked for the AI. */
  text: z.string(),
  sections: z.array(KbPreviewSectionSchema),
  counts: KbSanitizeCountsSchema,
  hiddenCount: z.number().int().min(0),
  generation: z.number().int().min(0),
  /** The indexed chunks already reflect `generation`. */
  upToDate: z.boolean(),
});
export type KbPreviewResponse = z.infer<typeof KbPreviewResponseSchema>;
