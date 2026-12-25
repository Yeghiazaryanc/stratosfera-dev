import { KB_SPREADSHEET_MAX_ROWS, type KnowledgeFileKind } from '@stratosfera/shared';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { MAX_EXTRACTED_CHARS, MAX_PDF_PAGES } from '../../lib/file-parsing/limits';
import { ZipGuardError, cleanOfficeFile } from '../../lib/file-parsing/zip-guard';
import {
  SpreadsheetError,
  parseCsv,
  parseXlsx,
  renderTableAsText,
} from '../../lib/spreadsheet-parser';
import { decodeStrictUtf8 } from './file-validator';
import { KnowledgeIndexingError } from './indexing-errors';

/**
 * Whitespace normalisation that is safe for Armenian (U+0530–U+058F),
 * Cyrillic and Latin: only spaces, control characters and line structure are
 * touched — letters and punctuation (incl. `։`, `՞`, `«»`) are preserved.
 */
export function normalizeExtractedText(raw: string): string {
  return (
    raw
      .normalize('NFC')
      .replace(/\r\n?/g, '\n')
      // Soft hyphens / zero-width chars left by PDF and Word exports.
      .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
      // Remaining C0/C1 controls except tab and newline.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
      // Unicode spaces (NBSP, thin, ideographic, …) and tabs → plain space.
      .replace(/[\t\p{Zs}]+/gu, ' ')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

export function capChars(text: string, max: number): string {
  if (text.length <= max) return text;
  // Do not split a surrogate pair at the boundary.
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut;
}

/** Page by page, so that reading stops as soon as there is more text than can be indexed. */
async function extractPdf(bytes: Buffer): Promise<string> {
  // Copy: pdf.js transfers (detaches) the buffer it is given.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const pages: string[] = [];
    let chars = 0;
    const lastPage = Math.min(pdf.numPages, MAX_PDF_PAGES);
    for (let page = 1; page <= lastPage && chars < MAX_EXTRACTED_CHARS; page++) {
      const { text } = await extractText(pdf, { mergePages: false, pages: [page] });
      const pageText = text.join('');
      pages.push(pageText);
      chars += pageText.length;
      (await pdf.getPage(page)).cleanup();
    }
    return pages.join('\n\n');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Raw text only: `convertToHtml` would inline every picture as base64. */
async function extractDocx(bytes: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer: await cleanOfficeFile(bytes, 'docx') });
  return result.value;
}

async function extractSpreadsheet(bytes: Buffer, kind: 'csv' | 'xlsx'): Promise<string> {
  const options = { maxRows: KB_SPREADSHEET_MAX_ROWS };
  if (kind === 'xlsx') return renderTableAsText(await parseXlsx(bytes, options));
  const decoded = decodeStrictUtf8(bytes);
  if (decoded === null) throw new KnowledgeIndexingError('FILE_TYPE_MISMATCH');
  return renderTableAsText(parseCsv(decoded, options));
}

function toIndexingError(err: unknown): KnowledgeIndexingError {
  if (err instanceof KnowledgeIndexingError) return err;
  if (err instanceof SpreadsheetError) {
    if (err.code === 'TOO_MANY_ROWS') return new KnowledgeIndexingError('TOO_MANY_ROWS');
    if (err.code === 'EMPTY') return new KnowledgeIndexingError('NO_TEXT');
  }
  if (err instanceof SpreadsheetError || err instanceof ZipGuardError) {
    if (err.code === 'TOO_COMPLEX') {
      return new KnowledgeIndexingError('FILE_TOO_COMPLEX', { cause: err });
    }
    if (err.code === 'TYPE_MISMATCH') {
      return new KnowledgeIndexingError('FILE_TYPE_MISMATCH', { cause: err });
    }
  }
  return new KnowledgeIndexingError('EXTRACTION_FAILED', { cause: err });
}

/**
 * Extracts clean UTF-8 text; parser failures become a user-safe EXTRACTION_FAILED.
 * Untrusted files must go through `createFileParser`, which runs this in a child process.
 */
export async function extractDocumentText(bytes: Buffer, kind: KnowledgeFileKind): Promise<string> {
  let raw: string;
  try {
    switch (kind) {
      case 'pdf':
        raw = await extractPdf(bytes);
        break;
      case 'docx':
        raw = await extractDocx(bytes);
        break;
      case 'text': {
        const decoded = decodeStrictUtf8(bytes);
        if (decoded === null) throw new KnowledgeIndexingError('FILE_TYPE_MISMATCH');
        raw = decoded;
        break;
      }
      case 'csv':
      case 'xlsx':
        raw = await extractSpreadsheet(bytes, kind);
        break;
    }
  } catch (err: unknown) {
    throw toIndexingError(err);
  }
  const text = normalizeExtractedText(capChars(raw, MAX_EXTRACTED_CHARS));
  if (text.length === 0) throw new KnowledgeIndexingError('NO_TEXT');
  return text;
}
