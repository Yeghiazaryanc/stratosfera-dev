import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { createDeflate } from 'node:zlib';

const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

/** Assembles numbered objects; xref offsets are computed, so pdf.js needs no recovery mode. */
function assemble(objects: readonly (string | Buffer)[]): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let length = 9;
  const push = (part: Buffer): void => {
    parts.push(part);
    length += part.length;
  };
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(length);
    push(Buffer.from(`${String(i + 1)} 0 obj\n`, 'latin1'));
    push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
    push(Buffer.from('\nendobj\n', 'latin1'));
  });
  const size = String(objects.length + 1);
  const xref = offsets.map((off) => `${String(off).padStart(10, '0')} 00000 n \n`).join('');
  push(
    Buffer.from(
      `xref\n0 ${size}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(length)}\n%%EOF\n`,
      'latin1',
    ),
  );
  return Buffer.concat(parts);
}

function textCommands(lines: readonly string[]): string {
  const escape = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  return [
    'BT',
    '/F1 12 Tf',
    '14 TL',
    '72 720 Td',
    ...lines.map((l) => `(${escape(l)}) Tj T*`),
    'ET',
  ].join('\n');
}

function page(contents: number, font: number): string {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${String(contents)} 0 R /Resources << /Font << /F1 ${String(font)} 0 R >> >> >>`;
}

/**
 * Builds a minimal, valid single-page PDF (Helvetica, WinAnsi) whose text
 * layer contains `lines`.
 */
export function buildPdf(lines: readonly string[]): Buffer {
  const content = textCommands(lines);
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    page(4, 5),
    `<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`,
    FONT,
  ]);
}

/**
 * Many pages sharing one compressed stream that ends in `paddingMb` of spaces:
 * tiny on disk, huge (one page) or endless (many pages) to read.
 */
export async function buildPaddedPdf(options: {
  lines: readonly string[];
  paddingMb: number;
  pages: number;
}): Promise<Buffer> {
  const chunk = Buffer.alloc(1024 * 1024, ' ');
  function* source(): Generator<Buffer> {
    yield Buffer.from(`${textCommands(options.lines)}\n`, 'latin1');
    for (let i = 0; i < options.paddingMb; i++) yield chunk;
  }
  const stream = await buffer(Readable.from(source()).pipe(createDeflate()));
  const numbers = Array.from({ length: options.pages }, (_, i) => i + 5);
  return assemble([
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${numbers.map((n) => `${String(n)} 0 R`).join(' ')}] /Count ${String(options.pages)} >>`,
    Buffer.concat([
      Buffer.from(`<< /Filter /FlateDecode /Length ${String(stream.length)} >>\nstream\n`),
      stream,
      Buffer.from('\nendstream'),
    ]),
    FONT,
    ...numbers.map(() => page(3, 4)),
  ]);
}
