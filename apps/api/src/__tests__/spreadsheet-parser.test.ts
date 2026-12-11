import { AppError } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import {
  SpreadsheetError,
  detectDelimiter,
  neutralizeFormula,
  parseCsv,
  parseCsvMatrix,
  parseXlsx,
  renderTableAsText,
} from '../lib/spreadsheet-parser';
import { validateFileSignature } from '../modules/knowledge/file-validator';
import { extractDocumentText } from '../modules/knowledge/extractors';
import { KnowledgeIndexingError } from '../modules/knowledge/indexing-errors';
import { detectColumns, parseServiceRows } from '../modules/services/services-import';
import { buildXlsx } from './helpers/xlsx-fixture';

const OPTIONS = { maxRows: 200 };

describe('parseCsvMatrix (RFC 4180)', () => {
  it('handles quotes, escaped quotes, embedded delimiters / newlines, CRLF and a BOM', () => {
    const csv =
      '﻿name,price,description\r\n"Cut, wash","12,000","He said ""wow""\nnext line"\r\nColor,15000,\r\n';
    expect(parseCsvMatrix(csv)).toEqual([
      ['name', 'price', 'description'],
      ['Cut, wash', '12,000', 'He said "wow"\nnext line'],
      ['Color', '15000', ''],
    ]);
  });

  it('auto-detects semicolon and tab delimiters', () => {
    expect(detectDelimiter('name;price;duration\nA;1;2')).toBe(';');
    expect(detectDelimiter('name\tprice\nA\t1')).toBe('\t');
    expect(detectDelimiter('"a;b",c\n')).toBe(',');
    expect(parseCsvMatrix('name;price\nManicure;10000')).toEqual([
      ['name', 'price'],
      ['Manicure', '10000'],
    ]);
  });

  it('rejects an unterminated quoted field', () => {
    expect(() => parseCsvMatrix('name\n"broken')).toThrow(SpreadsheetError);
  });
});

describe('parseCsv / parseXlsx', () => {
  it('skips blank rows and pads ragged rows to the header width', () => {
    const table = parseCsv('name,price,duration\n\nHaircut,12000\n,,\n', OPTIONS);
    expect(table.headers).toEqual(['name', 'price', 'duration']);
    expect(table.rows).toEqual([['Haircut', '12000', '']]);
  });

  it('rejects files with no data rows and files over the row limit', () => {
    expect(() => parseCsv('name,price\n', OPTIONS)).toThrow(SpreadsheetError);
    const big = [
      'name,price',
      ...Array.from({ length: 201 }, (_, i) => `S${String(i)},${String(i)}`),
    ];
    expect(() => parseCsv(big.join('\n'), OPTIONS)).toThrow(
      expect.objectContaining({ code: 'TOO_MANY_ROWS' }),
    );
    const kbLimit = ['name,price', ...Array.from({ length: 501 }, (_, i) => `S${String(i)},1`)];
    expect(() => parseCsv(kbLimit.join('\n'), { maxRows: 500 })).toThrow(
      expect.objectContaining({ code: 'TOO_MANY_ROWS' }),
    );
  });

  it('parses a real .xlsx workbook (numbers and Armenian text)', async () => {
    const bytes = buildXlsx([
      ['Ծառայություն', 'Գին', 'Տևողություն'],
      ['Կանացի սանրվածք', 12000, 60],
      ['Gel manicure', 10000, 75],
    ]);
    expect(validateFileSignature(bytes, 'xlsx')).toEqual({ ok: true });
    const table = await parseXlsx(bytes, OPTIONS);
    expect(table.headers).toEqual(['Ծառայություն', 'Գին', 'Տևողություն']);
    expect(table.rows).toEqual([
      ['Կանացի սանրվածք', '12000', '60'],
      ['Gel manicure', '10000', '75'],
    ]);
  });

  it('rejects an .xlsx over the row limit and a corrupt workbook', async () => {
    const rows: (string | number)[][] = [['name', 'price']];
    for (let i = 0; i < 201; i++) rows.push([`S${String(i)}`, i]);
    await expect(parseXlsx(buildXlsx(rows), OPTIONS)).rejects.toMatchObject({
      code: 'TOO_MANY_ROWS',
    });
    const corrupt = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64)]);
    await expect(parseXlsx(corrupt, OPTIONS)).rejects.toBeInstanceOf(SpreadsheetError);
  });
});

describe('formula-injection neutralisation', () => {
  it('prefixes formula-looking cells but keeps plain signed numbers', () => {
    expect(neutralizeFormula('=HYPERLINK("http://evil.example","Click")')).toBe(
      `'=HYPERLINK("http://evil.example","Click")`,
    );
    expect(neutralizeFormula('+cmd|calc')).toBe("'+cmd|calc");
    expect(neutralizeFormula('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(neutralizeFormula('-2+3')).toBe("'-2+3");
    expect(neutralizeFormula('-15')).toBe('-15');
    expect(neutralizeFormula('Haircut')).toBe('Haircut');
  });

  it('renders KB rows as one Markdown block per row, neutralised', () => {
    const text = renderTableAsText(
      parseCsv('name,price\n"=HYPERLINK(""http://x"")",5000\nColor,15000', OPTIONS),
    );
    expect(text).toContain(`name: '=HYPERLINK("http://x")`);
    expect(text).toContain('## Price list — row 2\nname: Color\nprice: 15000');
  });

  it('KB extractor indexes .csv and maps >500 rows to a permanent error', async () => {
    const csv = Buffer.from('service,price,discount\nBalayage,25000,10%\n', 'utf8');
    await expect(extractDocumentText(csv, 'csv')).resolves.toContain('service: Balayage');
    const big = Buffer.from(
      ['name,price', ...Array.from({ length: 501 }, (_, i) => `S${String(i)},1`)].join('\n'),
    );
    await expect(extractDocumentText(big, 'csv')).rejects.toMatchObject({
      code: 'TOO_MANY_ROWS',
    });
    await expect(extractDocumentText(big, 'csv')).rejects.toBeInstanceOf(KnowledgeIndexingError);
  });
});

describe('services import rows', () => {
  it('detects flexible EN / HY / RU headers', () => {
    expect(
      detectColumns(['Service', 'Price (AMD)', 'duration_minutes', 'Currency', 'Notes']),
    ).toEqual({ name: 0, price: 1, duration: 2, currency: 3, description: 4 });
    expect(detectColumns(['Услуга', 'Цена', 'Длительность'])).toEqual({
      name: 0,
      price: 1,
      duration: 2,
    });
  });

  it('converts prices to minor units, defaults duration and currency', () => {
    const { rows } = parseServiceRows(
      parseCsv(
        'name,price,currency,duration\nHaircut,"12 000 ֏",,45\nConsult,49.90,USD,\n',
        OPTIONS,
      ),
      'AMD',
    );
    expect(rows).toEqual([
      {
        name: 'Haircut',
        description: null,
        durationMinutes: 45,
        priceMinor: 12_000,
        currency: 'AMD',
      },
      {
        name: 'Consult',
        description: null,
        durationMinutes: 60,
        priceMinor: 4_990,
        currency: 'USD',
      },
    ]);
  });

  it('returns row-level errors keyed rows.<n>.<field>', () => {
    const table = parseCsv(
      'name,price,duration,currency\n,100,30,AMD\nX,abc,30,AMD\nY,100,3,AMD\nZ,-5,30,AMD\nW,10,30,GBP\nOK,10,30,AMD\nok,20,30,AMD\n',
      OPTIONS,
    );
    let error: unknown;
    try {
      parseServiceRows(table, 'AMD');
    } catch (err: unknown) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    const fieldErrors = error instanceof AppError ? (error.fieldErrors ?? {}) : {};
    expect(error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(Object.keys(fieldErrors).sort()).toEqual([
      'rows.1.name',
      'rows.2.price',
      'rows.3.duration',
      'rows.4.price',
      'rows.5.currency',
      'rows.7.name',
    ]);
  });

  it('requires name and price columns', () => {
    let error: unknown;
    try {
      parseServiceRows(parseCsv('foo,bar\n1,2\n', OPTIONS), 'AMD');
    } catch (err: unknown) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect(error instanceof AppError ? error.fieldErrors?.file : undefined).toHaveLength(2);
  });
});
