import { crc32 } from 'node:zlib';
import { type Entry, type ZipFile, fromBufferPromise } from 'yauzl';
import {
  XLSX_MAX_COLUMN,
  XLSX_MAX_ROW,
  ZIP_MAX_ENTRIES,
  ZIP_MAX_RATIO,
  ZIP_MAX_TOTAL_BYTES,
  ZIP_MAX_XML_PART_BYTES,
  ZIP_RATIO_MIN_BYTES,
} from './limits';

/**
 * Checks an Office file (`.xlsx` / `.docx`) before a parser unpacks it. The
 * parsers inflate without limits and allocate one array per missing row, so
 * a few hundred bytes are enough to exhaust memory.
 */

export type OfficeKind = 'xlsx' | 'docx';
export type ZipGuardErrorCode = 'INVALID_FILE' | 'TYPE_MISMATCH' | 'TOO_COMPLEX';

export class ZipGuardError extends Error {
  readonly code: ZipGuardErrorCode;

  constructor(code: ZipGuardErrorCode, reason: string, options?: { cause?: unknown }) {
    super(reason, options);
    this.name = 'ZipGuardError';
    this.code = code;
  }
}

const STORED = 0;
const DEFLATED = 8;

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const XML_WHITESPACE: ReadonlySet<number> = new Set([0x20, 0x09, 0x0a, 0x0d]);

/** Nothing but whitespace, or whitespace followed by `<`. */
function startsLikeMarkup(bytes: Buffer): boolean {
  let i = bytes.subarray(0, 3).equals(UTF8_BOM) ? 3 : 0;
  for (; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte !== undefined && !XML_WHITESPACE.has(byte)) return byte === 0x3c;
  }
  return true;
}

const XML_NAME = /\.(?:xml|rels|vml)$/iu;

/**
 * Inflates one entry, counting real bytes, and stops at the first one too many.
 * Returns the content of XML parts; other parts are only counted. A relationship
 * can point at any name, so content decides what is XML.
 */
async function readEntry(
  zip: ZipFile,
  entry: Entry,
  limits: { maxBytes: number; maxXmlBytes: number },
): Promise<{ size: number; xml: Buffer | null }> {
  const parts: Buffer[] = [];
  let size = 0;
  let isXml: boolean | undefined = XML_NAME.test(entry.fileName) ? true : undefined;
  const stream: AsyncIterable<Buffer> = await zip.openReadStreamPromise(entry);
  // Leaving the loop early destroys the stream.
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > limits.maxBytes) throw new ZipGuardError('TOO_COMPLEX', 'archive too large');
    if (isXml !== false) parts.push(chunk);
    if (size > limits.maxXmlBytes && isXml !== false) {
      isXml ??= startsLikeMarkup(Buffer.concat(parts));
      if (isXml) throw new ZipGuardError('TOO_COMPLEX', 'XML part too large');
      parts.length = 0;
    }
  }
  if (isXml === false) return { size, xml: null };
  const bytes = Buffer.concat(parts);
  return { size, xml: isXml === true || startsLikeMarkup(bytes) ? bytes : null };
}

const UTF16_BOM = /^(?:\u00FF\u00FE|\u00FE\u00FF)/u;
const XML_ENCODING = /^(?:\u00EF\u00BB\u00BF)?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']*)["']/iu;
const SUPPORTED_ENCODINGS: ReadonlySet<string> = new Set(['utf-8', 'utf8', 'us-ascii', 'ascii']);
const DTD = /<!(?:DOCTYPE|ENTITY)/iu;

/** `xml` holds one character per byte (latin1), so markup is matched byte by byte. */
function assertPlainXml(xml: string): void {
  // Any other encoding could hide markup from the checks below.
  if (UTF16_BOM.test(xml) || xml.includes('\0')) {
    throw new ZipGuardError('INVALID_FILE', 'XML part is not UTF-8');
  }
  const encoding = XML_ENCODING.exec(xml.slice(0, 1_000))?.[1];
  if (encoding !== undefined && !SUPPORTED_ENCODINGS.has(encoding.toLowerCase())) {
    throw new ZipGuardError('INVALID_FILE', 'XML part declares another encoding');
  }
  if (DTD.test(xml)) throw new ZipGuardError('INVALID_FILE', 'XML part declares a DTD');
}

const ADDRESSED_TAG = /<(?:[^\s<>/:]*:)?(row|col|c)(?=[\s/>])/gu;
/**
 * The one form of attributes that every parser reads the same way. The sheet
 * parser recovers from malformed ones by guessing, and could then find an
 * address that was not seen here.
 */
const STRICT_ATTRIBUTES =
  /((?:[\t\n\r ]+[A-Za-z_:][\w.:-]*=(?:"[^"<]*"|'[^'<]*'))*)[\t\n\r ]*\/?>/uy;
const ATTRIBUTE = /[\t\n\r ]([A-Za-z_:][\w.:-]*)=(?:"([^"<]*)"|'([^'<]*)')/gu;
const CELL_REFERENCE = /^([A-Za-z]{1,3})(\d{1,7})$/u;

/** Strict decimal: rejects `9e8`, entities and anything else a parser might still convert. */
function assertInRange(value: string, max: number): void {
  if (!/^\d{1,7}$/u.test(value) || Number(value) > max) {
    throw new ZipGuardError('TOO_COMPLEX', 'sheet address out of range');
  }
}

/** Three letters at most, so the result cannot overflow. */
function columnNumber(letters: string): number {
  let column = 0;
  for (const letter of letters.toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
  return column;
}

function assertAddress(tag: string, name: string, value: string): void {
  if (tag === 'col') {
    if (name === 'min' || name === 'max') assertInRange(value, XLSX_MAX_COLUMN);
    return;
  }
  if (name !== 'r') return;
  if (tag === 'row') {
    assertInRange(value, XLSX_MAX_ROW);
    return;
  }
  const [, letters, row] = CELL_REFERENCE.exec(value) ?? [];
  if (letters === undefined || row === undefined || columnNumber(letters) > XLSX_MAX_COLUMN) {
    throw new ZipGuardError('TOO_COMPLEX', 'cell address out of range');
  }
  assertInRange(row, XLSX_MAX_ROW);
}

/** Applied to every XML part: relationships decide which one is the sheet, not its name. */
function assertSheetAddresses(xml: string): void {
  for (const match of xml.matchAll(ADDRESSED_TAG)) {
    const [start, tag = ''] = match;
    STRICT_ATTRIBUTES.lastIndex = match.index + start.length;
    const attributes = STRICT_ATTRIBUTES.exec(xml)?.[1];
    if (attributes === undefined) throw new ZipGuardError('TOO_COMPLEX', 'malformed sheet tag');
    for (const [, name = '', double, single] of attributes.matchAll(ATTRIBUTE)) {
      // The parser drops namespace prefixes as well.
      assertAddress(tag, name.slice(name.lastIndexOf(':') + 1), double ?? single ?? '');
    }
  }
}

function assertExpectedParts(names: ReadonlySet<string>, kind: OfficeKind): void {
  const main =
    kind === 'xlsx'
      ? names.has('xl/workbook.xml')
      : [...names].some((name) => name.startsWith('word/'));
  if (!main || !names.has('[content_types].xml')) {
    throw new ZipGuardError('TYPE_MISMATCH', `not a ${kind} package`);
  }
}

interface Part {
  name: string;
  data: Buffer;
}

const UTF8_NAMES = 0x0800;
const ZIP_VERSION = 20;

/** Plain archive: nothing compressed, local and central headers always agree. */
function packStored(parts: readonly Part[]): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, 'utf8');
    // Shared by both headers: version, flags, method, time, date, CRC, sizes, name length, extra.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(ZIP_VERSION, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(STORED, 4);
    common.writeUInt32LE(crc32(part.data), 10);
    common.writeUInt32LE(part.data.length, 14);
    common.writeUInt32LE(part.data.length, 18);
    common.writeUInt16LE(name.length, 22);
    files.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, part.data);

    const start = Buffer.alloc(6);
    start.write('PK\x01\x02', 'latin1');
    start.writeUInt16LE(ZIP_VERSION, 4);
    const end = Buffer.alloc(14);
    end.writeUInt32LE(offset, 10);
    directory.push(start, common, end, name);

    offset += 4 + common.length + name.length + part.data.length;
    directorySize += start.length + common.length + end.length + name.length;
  }
  const trailer = Buffer.alloc(22);
  trailer.write('PK\x05\x06', 'latin1');
  trailer.writeUInt16LE(parts.length, 8);
  trailer.writeUInt16LE(parts.length, 10);
  trailer.writeUInt32LE(directorySize, 12);
  trailer.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, trailer]);
}

async function readCheckedParts(zip: ZipFile, kind: OfficeKind): Promise<Part[]> {
  if (zip.entryCount > ZIP_MAX_ENTRIES) throw new ZipGuardError('TOO_COMPLEX', 'too many entries');
  const maxXmlBytes = ZIP_MAX_XML_PART_BYTES[kind];
  const parts: Part[] = [];
  const names = new Set<string>();
  let total = 0;

  // yauzl itself rejects absolute paths and `..` segments.
  for await (const entry of zip.eachEntry()) {
    const name = entry.fileName.toLowerCase();
    if (names.has(name)) throw new ZipGuardError('INVALID_FILE', 'duplicate entry');
    names.add(name);
    if (entry.isEncrypted()) throw new ZipGuardError('INVALID_FILE', 'encrypted entry');
    if (entry.compressionMethod !== STORED && entry.compressionMethod !== DEFLATED) {
      throw new ZipGuardError('INVALID_FILE', 'unsupported compression method');
    }

    const part = await readEntry(zip, entry, {
      maxBytes: ZIP_MAX_TOTAL_BYTES - total,
      maxXmlBytes,
    });
    total += part.size;
    if (part.xml === null) continue;
    if (part.size > ZIP_RATIO_MIN_BYTES && part.size > entry.compressedSize * ZIP_MAX_RATIO) {
      throw new ZipGuardError('TOO_COMPLEX', 'XML part compressed too well');
    }
    // The whole part is checked at once: no tag can hide between two stream chunks.
    const xml = part.xml.toString('latin1');
    // Drawing apps put a harmless DOCTYPE into SVG pictures.
    if (!name.endsWith('.svg')) assertPlainXml(xml);
    if (kind === 'xlsx') assertSheetAddresses(xml);
    parts.push({ name: entry.fileName, data: part.xml });
  }
  assertExpectedParts(names, kind);
  return parts;
}

/**
 * Checks the file and returns a new archive with only the XML parts that were
 * checked. Parsers must get this one, never the original: ZIP readers disagree
 * on crafted archives, so a parser could find parts that were not seen here.
 */
export async function cleanOfficeFile(bytes: Buffer, kind: OfficeKind): Promise<Buffer> {
  try {
    return packStored(await readCheckedParts(await fromBufferPromise(bytes), kind));
  } catch (err: unknown) {
    if (err instanceof ZipGuardError) throw err;
    // Not a ZIP, truncated, or real sizes differ from the declared ones.
    throw new ZipGuardError('INVALID_FILE', 'unreadable ZIP archive', { cause: err });
  }
}
