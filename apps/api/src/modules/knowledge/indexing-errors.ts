export type IndexingErrorCode =
  | 'FILE_MISSING'
  | 'FILE_TOO_LARGE'
  | 'FILE_TYPE_MISMATCH'
  | 'UNSUPPORTED_TYPE'
  | 'EXTRACTION_FAILED'
  | 'NO_TEXT'
  | 'TOO_MANY_ROWS'
  | 'FILE_TOO_COMPLEX'
  | 'EMBEDDING_FAILED'
  | 'INTERNAL';

/** User-safe messages persisted to `knowledge_sources.error_message` (never raw errors). */
export const INDEXING_ERROR_MESSAGES: Readonly<Record<IndexingErrorCode, string>> = {
  FILE_MISSING: 'The uploaded file could not be found. Please upload it again.',
  FILE_TOO_LARGE: 'The file is larger than the 10 MB limit.',
  FILE_TYPE_MISMATCH:
    'The file content does not match its declared type. Please upload a genuine PDF, DOCX, CSV, XLSX or text file.',
  UNSUPPORTED_TYPE: 'This source type cannot be indexed.',
  EXTRACTION_FAILED:
    'We could not read text from this file. It may be corrupted, password-protected, or contain only scanned images.',
  NO_TEXT: 'No readable text was found in this document.',
  TOO_MANY_ROWS: 'The spreadsheet has more than 500 rows. Split it into smaller files.',
  FILE_TOO_COMPLEX:
    'This file is too large or complex to process. Simplify it or split it into smaller files.',
  EMBEDDING_FAILED: 'The AI embedding service is temporarily unavailable. Please re-index later.',
  INTERNAL: 'Indexing failed due to an internal error. Please try re-indexing.',
};

/**
 * Typed indexing failure. `retryable: false` failures are permanent for the
 * given bytes (spoofed type, no text, …) — retrying would only waste work.
 */
export class KnowledgeIndexingError extends Error {
  readonly code: IndexingErrorCode;
  readonly retryable: boolean;

  constructor(code: IndexingErrorCode, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(INDEXING_ERROR_MESSAGES[code], { cause: options.cause });
    this.name = 'KnowledgeIndexingError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }

  get userMessage(): string {
    return INDEXING_ERROR_MESSAGES[this.code];
  }
}
