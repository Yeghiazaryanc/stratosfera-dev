import type { KnowledgeFileKind } from '@stratosfera/shared';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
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

async function extractPdf(bytes: Buffer): Promise<string> {
  // Copy: pdf.js transfers (detaches) the buffer it is given.
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    return text.join('\n\n');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

async function extractDocx(bytes: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer: bytes });
  return result.value;
}

/** Extracts clean UTF-8 text; parser failures become a user-safe EXTRACTION_FAILED. */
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
    }
  } catch (err: unknown) {
    if (err instanceof KnowledgeIndexingError) throw err;
    throw new KnowledgeIndexingError('EXTRACTION_FAILED', { cause: err });
  }
  const text = normalizeExtractedText(raw);
  if (text.length === 0) throw new KnowledgeIndexingError('NO_TEXT');
  return text;
}
