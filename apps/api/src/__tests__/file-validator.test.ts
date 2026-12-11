import { describe, expect, it } from 'vitest';
import { assertFileSignature, validateFileSignature } from '../modules/knowledge/file-validator';
import { KnowledgeIndexingError } from '../modules/knowledge/indexing-errors';
import { buildPdf } from './helpers/pdf-fixture';

const docxHeader = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(32)]);

describe('validateFileSignature', () => {
  it('accepts a real %PDF- header', () => {
    expect(validateFileSignature(buildPdf(['hello']), 'pdf')).toEqual({ ok: true });
  });

  it('accepts a DOCX (ZIP) header', () => {
    expect(validateFileSignature(docxHeader, 'docx')).toEqual({ ok: true });
  });

  it('rejects a spoofed .pdf that is plain text', () => {
    const result = validateFileSignature(
      Buffer.from('just some text pretending to be a PDF'),
      'pdf',
    );
    expect(result.ok).toBe(false);
  });

  it('rejects a PDF declared as DOCX and vice versa', () => {
    expect(validateFileSignature(buildPdf(['x']), 'docx').ok).toBe(false);
    expect(validateFileSignature(docxHeader, 'pdf').ok).toBe(false);
  });

  it('accepts UTF-8 text in HY / RU / EN (with or without BOM)', () => {
    const text = 'Բարև, Привет, Hello';
    expect(validateFileSignature(Buffer.from(text, 'utf8'), 'text').ok).toBe(true);
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
    expect(validateFileSignature(bom, 'text').ok).toBe(true);
  });

  it('rejects text with NUL bytes, invalid UTF-8, or no bytes', () => {
    expect(validateFileSignature(Buffer.from([0x68, 0x00, 0x69]), 'text').ok).toBe(false);
    expect(validateFileSignature(Buffer.from([0xc3, 0x28]), 'text').ok).toBe(false);
    expect(validateFileSignature(Buffer.alloc(0), 'text').ok).toBe(false);
  });

  it('throws a user-safe, non-retryable error', () => {
    let caught: unknown;
    try {
      assertFileSignature(Buffer.from('not a pdf'), 'pdf');
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(KnowledgeIndexingError);
    if (!(caught instanceof KnowledgeIndexingError)) return;
    expect(caught.code).toBe('FILE_TYPE_MISMATCH');
    expect(caught.retryable).toBe(false);
    expect(caught.userMessage).not.toMatch(/at |\n|Error/);
  });
});
