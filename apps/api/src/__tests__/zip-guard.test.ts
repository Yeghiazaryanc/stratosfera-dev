import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { type OfficeKind, cleanOfficeFile } from '../lib/file-parsing/zip-guard';
import { buildDocx, docxEntries, wordXml } from './helpers/docx-fixture';
import { buildXlsx, sheetXml, xlsxEntries } from './helpers/xlsx-fixture';
import { type ZipEntry, buildZip } from './helpers/zip-fixture';

const MB = 1024 * 1024;
const ROW = '<row r="1"><c r="A1"><v>1</v></c></row>';

function check(entries: readonly ZipEntry[], kind: OfficeKind = 'xlsx'): Promise<Buffer> {
  return cleanOfficeFile(buildZip(entries), kind);
}

/** Whitespace that compresses badly, so only the size limit can stop it. */
function randomBlanks(size: number): Buffer {
  const bytes = randomBytes(size);
  for (let i = 0; i < size; i++) bytes[i] = (bytes[i] ?? 0) % 2 === 0 ? 0x20 : 0x0a;
  return bytes;
}

const sheet = (data: string) => check(xlsxEntries(sheetXml(data)));
const withPart = (part: ZipEntry) => check([...xlsxEntries(sheetXml(ROW)), part]);

describe('genuine files', () => {
  it('accepts workbooks and documents, stored or deflated', async () => {
    await cleanOfficeFile(
      buildXlsx([
        ['Name', 'Price'],
        ['Սանրվածք', 1],
      ]),
      'xlsx',
    );
    await cleanOfficeFile(buildDocx(['Բարև', 'Привет']), 'docx');
  });

  it('accepts the last Excel column, a `col` range to it, and empty rows', async () => {
    await sheet(
      `<cols><col min="1" max="16384"/></cols><row/><row r="100000"><c r="XFD100000"/></row>`,
    );
  });

  it('accepts the tag forms that spreadsheet apps write', async () => {
    await sheet(
      '<x:cols><x:col min="1" max="3" width="9.5" customWidth="1"/></x:cols>' +
        '<row r="1" spans="1:3" ht="15.75" x14ac:dyDescent="0.25"><c r="A1" s="1" t="s"><v>0</v></c>' +
        `<c\n  r='B1'\n  t='str'\n><f>IF(A1&lt;2,"a","b")</f></c><c r="C1" /></row>`,
    );
    // Drawing anchors use the same tag names for plain numbers.
    await withPart({
      name: 'xl/drawings/drawing1.xml',
      data: '<xdr:from><xdr:col>1</xdr:col><xdr:row>900000000</xdr:row></xdr:from>',
    });
  });

  it('accepts pictures, including an SVG with a DOCTYPE and a blank bitmap', async () => {
    await withPart({ name: 'xl/media/a.svg', data: '<!DOCTYPE svg><svg/>' });
    await withPart({ name: 'xl/media/b.bmp', data: Buffer.alloc(5 * MB), method: 8 });
  });
});

describe('archive structure', () => {
  const complex = { code: 'TOO_COMPLEX' };
  const invalid = { code: 'INVALID_FILE' };

  it('stops inflating a part as soon as it passes its limit', async () => {
    // The rest of each part is garbage: reading on would fail as INVALID_FILE instead.
    const cut = (limitMb: number, name: string): ZipEntry => {
      const stream = deflateRawSync(randomBlanks((limitMb + 1) * MB));
      stream.fill(0xff, Math.floor(stream.length * (1 - 0.5 / (limitMb + 1))));
      return { name, data: stream, method: 8, rawDeflate: true, declaredSize: 48 * MB };
    };
    for (const name of ['xl/big.xml', 'xl/embeddings/big.bin']) {
      await expect(withPart(cut(20, name)), name).rejects.toMatchObject(complex);
    }
    const word = [...docxEntries(wordXml('')), cut(8, 'word/big.xml')];
    await expect(check(word, 'docx')).rejects.toMatchObject(complex);
  });

  it('counts pictures towards the total', async () => {
    const media = [1, 2, 3].map((n) => ({
      name: `xl/media/${String(n)}.bmp`,
      data: Buffer.alloc(18 * MB),
      method: 8,
    }));
    await expect(check([...xlsxEntries(sheetXml(ROW)), ...media])).rejects.toMatchObject(complex);
  });

  it('rejects an extreme compression ratio before the size limit', async () => {
    const data = `<a>${' '.repeat(2 * MB)}</a>`;
    await expect(withPart({ name: 'xl/a.xml', data, method: 8 })).rejects.toMatchObject(complex);
    // Same size, not compressed.
    await withPart({ name: 'xl/a.xml', data });
  });

  it('does not trust declared sizes', async () => {
    const lie = { name: 'xl/a.xml', data: `<a>${'b'.repeat(MB)}</a>`, method: 8, declaredSize: 10 };
    await expect(withPart(lie)).rejects.toMatchObject(invalid);
  });

  it('rejects too many entries', async () => {
    const many = Array.from({ length: 2_001 }, (_, i) => ({ name: `f${String(i)}`, data: '' }));
    await expect(check([...xlsxEntries(sheetXml(ROW)), ...many])).rejects.toMatchObject(complex);
  });

  it('rejects duplicate names, encryption, other methods and unsafe paths', async () => {
    await expect(withPart({ name: 'XL/workbook.xml', data: '<a/>' })).rejects.toMatchObject(
      invalid,
    );
    await expect(withPart({ name: 'a', data: 'x', encrypted: true })).rejects.toMatchObject(
      invalid,
    );
    // 9 = deflate64, 12 = bzip2, 14 = LZMA, 93 = zstd
    for (const method of [9, 12, 14, 93]) {
      await expect(withPart({ name: 'a', data: 'x', method })).rejects.toMatchObject(invalid);
    }
    await expect(withPart({ name: '../evil', data: 'x' })).rejects.toMatchObject(invalid);
  });

  it('rejects truncated archives and other bytes', async () => {
    const file = buildXlsx([['a'], ['b']]);
    await expect(cleanOfficeFile(file.subarray(0, file.length / 2), 'xlsx')).rejects.toMatchObject(
      invalid,
    );
    await expect(cleanOfficeFile(Buffer.from('%PDF-1.4'), 'xlsx')).rejects.toMatchObject(invalid);
  });

  it('tells packages apart by their exact main part', async () => {
    const mismatch = { code: 'TYPE_MISMATCH' };
    await expect(check([{ name: 'readme.txt', data: 'hi' }], 'docx')).rejects.toMatchObject(
      mismatch,
    );
    await expect(cleanOfficeFile(buildXlsx([['a'], ['b']]), 'docx')).rejects.toMatchObject(
      mismatch,
    );
    await expect(cleanOfficeFile(buildDocx(['a']), 'xlsx')).rejects.toMatchObject(mismatch);
    // Binary workbook: right folder, wrong part.
    const xlsb = xlsxEntries(sheetXml(ROW)).map((e) =>
      e.name === 'xl/workbook.xml' ? { ...e, name: 'xl/workbook.bin' } : e,
    );
    await expect(check(xlsb)).rejects.toMatchObject(mismatch);
    // Part names are case-insensitive.
    await check(
      xlsxEntries(sheetXml(ROW)).map((e) =>
        e.name === 'xl/workbook.xml' ? { ...e, name: 'xl/Workbook.xml' } : e,
      ),
    );
  });
});

describe('XML declarations', () => {
  const invalid = { code: 'INVALID_FILE' };
  const DTD = '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>';

  it('rejects DOCTYPE and ENTITY in any part, whatever its name', async () => {
    await expect(check(docxEntries(DTD), 'docx')).rejects.toMatchObject(invalid);
    await expect(check(xlsxEntries(DTD))).rejects.toMatchObject(invalid);
    await expect(withPart({ name: 'xl/notes.txt', data: DTD })).rejects.toMatchObject(invalid);
    await expect(
      withPart({ name: 'xl/notes.txt', data: `\ufeff${' '.repeat(5_000)}${DTD.toLowerCase()}` }),
    ).rejects.toMatchObject(invalid);
  });

  it('finds it across every possible stream chunk boundary', async () => {
    // Inflate emits 16 KB chunks.
    for (let shift = 0; shift <= 10; shift++) {
      const data = `<a>${'b'.repeat(16_384 - 3 - shift)}<!DOCTYPE a></a>`;
      await expect(withPart({ name: 'xl/a.xml', data, method: 8 })).rejects.toMatchObject(invalid);
    }
  });

  it('rejects UTF-16, NUL bytes and other declared encodings', async () => {
    const le = Buffer.from(`\ufeff${DTD}`, 'utf16le');
    const be = Buffer.from(le).swap16();
    const parts = [
      le,
      be,
      le.subarray(2),
      Buffer.from('<a>\0</a>'),
      '<?xml version="1.0" encoding="UTF-7"?><a/>',
      "<?xml version='1.0' encoding='utf-16'?><a/>",
    ];
    for (const data of parts) {
      await expect(withPart({ name: 'xl/a.xml', data })).rejects.toMatchObject(invalid);
    }
  });
});

describe('sheet addresses', () => {
  const complex = { code: 'TOO_COMPLEX' };

  it.each([
    ['the audited row', '<row r="900000000"/>'],
    ['one row too many', '<row r="100001"/>'],
    ['single quotes', "<row r='900000000'/>"],
    ['spaces around =', '<row r = "900000000"/>'],
    ['an exponent', '<row r="9e8"/>'],
    ['hex', '<row r="0x35A4E900"/>'],
    ['an entity', '<row r="&#57;00000000"/>'],
    ['a prefix', '<x:row r="900000000"/>'],
    ['an empty prefix', '<:row r="900000000"/>'],
    ['a prefixed attribute', '<row x:r="900000000"/>'],
    ['a decoy tag in a comment', '<!-- <row a=" --><row r="900000000"/><!-- " > -->'],
    // The parser skips malformed attributes and resumes in the middle of them.
    ['an address inside a skipped value', `<row a= "x r='900000000' "/>`],
    ['an empty attribute name', '<row a:="z=" r="900000000"/>'],
    ['an unquoted value', '<row a=z=" r="900000000" b="/>'],
    ['an unclosed quote', `<row r="900000000" x='/>`],
    ['an unclosed quote in a cell', `<row><c r="A900000000" x='/></row>`],
    ['a decoy attribute with >', '<row a=">" r="900000000"/>'],
    ['a decoy r inside a value', `<row a="r='1'" r="900000000"/>`],
    ['a line break', '<row\nr="900000000"/>'],
    ['padding longer than any overlap', `<row${' '.repeat(40_000)}r="900000000"/>`],
    ['a cell row', '<row><c r="A900000000"/></row>'],
    ['a column past XFD', '<row><c r="XFE1"/></row>'],
    ['a long column', '<row><c r="ZZZZZZ1"/></row>'],
    ['an overflowing column', `<row><c r="${'Z'.repeat(400)}1"/></row>`],
    ['a column definition', '<col min="1" max="999999999"/>'],
  ])('rejects %s', async (_name, data) => {
    await expect(sheet(data)).rejects.toMatchObject(complex);
  });

  it('checks a sheet that hides behind another name', async () => {
    const data = sheetXml('<row r="900000000"/>');
    for (const name of ['xl/media/image1.png', 'xl/media/image1.svg', 'xl/embeddings/a.bin']) {
      await expect(withPart({ name, data }), name).rejects.toMatchObject(complex);
    }
    // More padding than the part limit, so the first kept bytes are all blank.
    const padded = Buffer.concat([randomBlanks(21 * MB), Buffer.from(data)]);
    await expect(
      withPart({ name: 'xl/embeddings/a.bin', data: padded, method: 8 }),
    ).rejects.toMatchObject(complex);
  });
});
