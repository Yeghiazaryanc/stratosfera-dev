import type { KnowledgeFileKind } from '@stratosfera/shared';
import { KnowledgeIndexingError } from './indexing-errors';

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** UTF-8 byte-order mark (tolerated and stripped for text files). */
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** ZIP entry name every SpreadsheetML workbook carries (stored uncompressed in the local header). */
const XLSX_WORKBOOK_ENTRY = Buffer.from('xl/workbook', 'ascii');

export type FileValidationResult = { ok: true } | { ok: false; reason: string };

/** Strict UTF-8 decode; `null` when the bytes are not valid UTF-8. */
export function decodeStrictUtf8(bytes: Uint8Array): string | null {
  const body = startsWith(bytes, UTF8_BOM) ? bytes.subarray(UTF8_BOM.length) : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    return null;
  }
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[i] !== prefix[i]) return false;
  return true;
}

/**
 * Pure magic-byte check: the file content must match the declared kind.
 * PDF → `%PDF-`; DOCX → ZIP local-file header `PK\x03\x04`; text → valid
 * UTF-8 without NUL bytes; CSV → like text; XLSX → ZIP header + an
 * `xl/workbook*` entry.
 */
export function validateFileSignature(
  bytes: Uint8Array,
  kind: KnowledgeFileKind,
): FileValidationResult {
  if (bytes.length === 0) return { ok: false, reason: 'empty file' };
  switch (kind) {
    case 'pdf':
      return startsWith(bytes, PDF_MAGIC)
        ? { ok: true }
        : { ok: false, reason: 'missing %PDF- header' };
    case 'docx':
      return startsWith(bytes, ZIP_MAGIC)
        ? { ok: true }
        : { ok: false, reason: 'missing ZIP header' };
    case 'xlsx':
      if (!startsWith(bytes, ZIP_MAGIC)) return { ok: false, reason: 'missing ZIP header' };
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(
        XLSX_WORKBOOK_ENTRY,
      )
        ? { ok: true }
        : { ok: false, reason: 'not a SpreadsheetML workbook' };
    case 'text':
    case 'csv': {
      if (bytes.includes(0)) return { ok: false, reason: 'contains NUL bytes' };
      return decodeStrictUtf8(bytes) === null
        ? { ok: false, reason: 'invalid UTF-8' }
        : { ok: true };
    }
  }
}

export function assertFileSignature(bytes: Uint8Array, kind: KnowledgeFileKind): void {
  const result = validateFileSignature(bytes, kind);
  if (!result.ok) {
    throw new KnowledgeIndexingError('FILE_TYPE_MISMATCH', {
      cause: new Error(`signature check failed for ${kind}: ${result.reason}`),
    });
  }
}
