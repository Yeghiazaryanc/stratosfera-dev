import { type SheetData, readSheet } from 'read-excel-file/node';
import { MAX_EXTRACTED_CHARS } from './file-parsing/limits';
import { ZipGuardError, cleanOfficeFile } from './file-parsing/zip-guard';

/**
 * `.csv` / `.xlsx` parsing shared by the knowledge-base extractor and the
 * services bulk import. Pure apart from the xlsx unzip; no SheetJS. Untrusted
 * files must go through `createFileParser`, which runs this in a child process.
 */

export type SpreadsheetErrorCode =
  'INVALID_FILE' | 'INVALID_ENCODING' | 'EMPTY' | 'TOO_MANY_ROWS' | 'TOO_COMPLEX';

export const SPREADSHEET_ERROR_MESSAGES: Readonly<Record<SpreadsheetErrorCode, string>> = {
  INVALID_FILE: 'The spreadsheet could not be read. Save it as .csv or .xlsx and try again.',
  INVALID_ENCODING: 'The CSV file must be UTF-8 encoded.',
  EMPTY: 'The spreadsheet has no data rows.',
  TOO_MANY_ROWS: 'The spreadsheet has too many rows.',
  TOO_COMPLEX:
    'This file is too large or complex to process. Simplify it or split it into smaller files.',
};

export class SpreadsheetError extends Error {
  readonly code: SpreadsheetErrorCode;

  constructor(code: SpreadsheetErrorCode, options?: { cause?: unknown }) {
    super(SPREADSHEET_ERROR_MESSAGES[code], options);
    this.name = 'SpreadsheetError';
    this.code = code;
  }
}

export interface SheetTable {
  /** Trimmed header cells (may be empty strings). */
  headers: string[];
  /** Data rows (header excluded, fully empty rows skipped), padded to `headers.length`. */
  rows: string[][];
}

export interface ParseOptions {
  maxRows: number;
}

const MAX_COLUMNS = 50;
const MAX_CELL_CHARS = 2_000;

function cleanCell(value: string): string {
  const trimmed = value.replace(/\r\n?/gu, '\n').trim();
  return trimmed.length > MAX_CELL_CHARS ? trimmed.slice(0, MAX_CELL_CHARS) : trimmed;
}

function toTable(matrix: readonly (readonly string[])[], options: ParseOptions): SheetTable {
  const nonEmpty = matrix.filter((row) => row.some((cell) => cell.trim() !== ''));
  const [headerRow, ...dataRows] = nonEmpty;
  if (headerRow === undefined || dataRows.length === 0) throw new SpreadsheetError('EMPTY');
  if (dataRows.length > options.maxRows) throw new SpreadsheetError('TOO_MANY_ROWS');
  const width = Math.min(MAX_COLUMNS, Math.max(headerRow.length, ...dataRows.map((r) => r.length)));
  const pad = (row: readonly string[]) =>
    Array.from({ length: width }, (_, i) => cleanCell(row[i] ?? ''));
  const table = { headers: pad(headerRow), rows: dataRows.map(pad) };
  const chars = [table.headers, ...table.rows].flat().reduce((sum, cell) => sum + cell.length, 0);
  // An error, not a cut: a partial import would silently drop services.
  if (chars > MAX_EXTRACTED_CHARS) throw new SpreadsheetError('TOO_COMPLEX');
  return table;
}

/** Picks the delimiter that occurs most often (outside quotes) in the first line. */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && (ch === ',' || ch === ';' || ch === '\t')) counts[ch] += 1;
  }
  if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';';
  if (counts['\t'] > counts[',']) return '\t';
  return ',';
}

/**
 * RFC 4180 CSV → string matrix: quoted fields, `""` escapes, embedded
 * delimiters / newlines, CRLF or LF line ends, optional UTF-8 BOM.
 */
export function parseCsvMatrix(input: string): string[][] {
  const text = input.startsWith('﻿') ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (text.charAt(i + 1) === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text.charAt(i + 1) === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (quoted) throw new SpreadsheetError('INVALID_FILE');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseCsv(text: string, options: ParseOptions): SheetTable {
  return toTable(parseCsvMatrix(text), options);
}

function formatDate(date: Date): string {
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

/** First worksheet of an `.xlsx` (cached formula results, never evaluated). */
export async function parseXlsx(bytes: Buffer, options: ParseOptions): Promise<SheetTable> {
  let data: SheetData;
  try {
    data = await readSheet(await cleanOfficeFile(bytes, 'xlsx'), 1);
  } catch (err: unknown) {
    if (err instanceof ZipGuardError && err.code === 'TOO_COMPLEX') {
      throw new SpreadsheetError('TOO_COMPLEX', { cause: err });
    }
    throw new SpreadsheetError('INVALID_FILE', { cause: err });
  }
  // +1 header, +slack for blank rows; bail out early on huge sheets.
  if (data.length > options.maxRows * 2 + 50) throw new SpreadsheetError('TOO_MANY_ROWS');
  const matrix = data.map((row) =>
    row.map((cell) => {
      if (cell === null) return '';
      if (cell instanceof Date) return formatDate(cell);
      return String(cell);
    }),
  );
  return toTable(matrix, options);
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/u;
const PLAIN_NUMBER = /^[+-]?\d+(?:[.,]\d+)?$/u;

/**
 * CSV / formula-injection guard (OWASP): a cell that would be interpreted as a
 * formula by a spreadsheet app (`=`, `+`, `-`, `@`, tab, CR) is prefixed with
 * `'`. Plain signed numbers are left as they are.
 */
export function neutralizeFormula(cell: string): string {
  if (!FORMULA_PREFIX.test(cell) || PLAIN_NUMBER.test(cell)) return cell;
  return `'${cell}`;
}

/**
 * Renders rows as one Markdown block per row (`Header: value` lines). This
 * keeps each price / package together within a chunk, so RAG answers are
 * accurate.
 */
export function renderTableAsText(table: SheetTable, title = 'Price list'): string {
  const headers = table.headers.map((h, i) =>
    h === '' ? `Column ${String(i + 1)}` : neutralizeFormula(h),
  );
  const blocks = table.rows.map((row, index) => {
    const lines = row
      .map((cell, i) => (cell === '' ? null : `${headers[i] ?? ''}: ${neutralizeFormula(cell)}`))
      .filter((line): line is string => line !== null);
    return [`## ${title} — row ${String(index + 1)}`, ...lines].join('\n');
  });
  const text = blocks.join('\n\n');
  // Headers repeat in every block, so the text can far exceed the table itself.
  if (text.length > MAX_EXTRACTED_CHARS) throw new SpreadsheetError('TOO_COMPLEX');
  return text;
}
