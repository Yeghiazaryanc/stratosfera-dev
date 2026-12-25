import { hiddenTotal, sanitizeKnowledgeText } from '@stratosfera/shared';
import { decodeStrictUtf8 } from '../../modules/knowledge/file-validator';
import { extractDocumentText } from '../../modules/knowledge/extractors';
import { extractPageText } from '../../modules/knowledge/html-extractor';
import {
  type IndexingErrorCode,
  KnowledgeIndexingError,
} from '../../modules/knowledge/indexing-errors';
import {
  type SheetTable,
  SpreadsheetError,
  type SpreadsheetErrorCode,
  parseCsv,
  parseXlsx,
} from '../spreadsheet-parser';
import type { ParseFailureCode, ParseRequest, ParseResult } from './protocol';

/** Runs only inside the parser child process: every step here can be made to hang or run out of memory. */

async function parseTable(
  bytes: Buffer,
  kind: 'csv' | 'xlsx',
  maxRows: number,
): Promise<SheetTable> {
  if (kind === 'xlsx') return parseXlsx(bytes, { maxRows });
  const text = decodeStrictUtf8(bytes);
  if (text === null) throw new SpreadsheetError('INVALID_ENCODING');
  return parseCsv(text, { maxRows });
}

export async function parseFile(request: ParseRequest): Promise<ParseResult> {
  switch (request.task) {
    case 'knowledge': {
      const extracted = await extractDocumentText(Buffer.from(request.bytes), request.kind);
      const { text, counts } = sanitizeKnowledgeText(extracted);
      return { task: 'knowledge', text, hiddenLines: hiddenTotal(counts) };
    }
    case 'table': {
      const table = await parseTable(Buffer.from(request.bytes), request.kind, request.maxRows);
      return { task: 'table', headers: table.headers, rows: table.rows };
    }
    case 'html':
      return { task: 'html', ...extractPageText(request.body, request.contentType) };
  }
}

const SPREADSHEET_CODES: Readonly<Record<SpreadsheetErrorCode, ParseFailureCode>> = {
  INVALID_FILE: 'INVALID_FILE',
  INVALID_ENCODING: 'TYPE_MISMATCH',
  EMPTY: 'EMPTY',
  TOO_MANY_ROWS: 'TOO_MANY_ROWS',
  TOO_COMPLEX: 'TOO_COMPLEX',
};

const INDEXING_CODES: Readonly<Partial<Record<IndexingErrorCode, ParseFailureCode>>> = {
  FILE_TYPE_MISMATCH: 'TYPE_MISMATCH',
  NO_TEXT: 'EMPTY',
  TOO_MANY_ROWS: 'TOO_MANY_ROWS',
  FILE_TOO_COMPLEX: 'TOO_COMPLEX',
};

export function failureCode(err: unknown): ParseFailureCode {
  if (err instanceof SpreadsheetError) return SPREADSHEET_CODES[err.code];
  if (err instanceof KnowledgeIndexingError) return INDEXING_CODES[err.code] ?? 'INVALID_FILE';
  return 'INVALID_FILE';
}
