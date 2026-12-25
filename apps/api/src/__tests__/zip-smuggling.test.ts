import { describe, expect, it } from 'vitest';
import { parseXlsx } from '../lib/spreadsheet-parser';
import { extractDocumentText } from '../modules/knowledge/extractors';
import { docxEntries, wordXml } from './helpers/docx-fixture';
import { sheetXml, xlsxEntries } from './helpers/xlsx-fixture';
import { buildZip } from './helpers/zip-fixture';

/**
 * ZIP readers disagree on crafted archives: the guard reads the central
 * directory, one parser the local headers, the other one past the declared
 * count. The parsers must only ever see parts that were checked.
 */

const cell = (ref: string, text: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const sheet = (text: string) =>
  sheetXml(`<row r="1">${cell('A1', 'name')}</row><row r="2">${cell('A2', text)}</row>`);
const paragraph = (text: string) => wordXml(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`);

describe('parts hidden from the guard never reach a parser', () => {
  it('xlsx: a local header that names another part', async () => {
    const bytes = buildZip([
      ...xlsxEntries(sheet('checked')),
      {
        name: 'xl/worksheets/sheet1.xml',
        centralName: 'xl/media/a.bin',
        data: sheet('smuggled'),
        method: 8,
      },
    ]);
    expect((await parseXlsx(bytes, { maxRows: 10 })).rows).toEqual([['checked']]);
  });

  it('docx: a central record beyond the declared count', async () => {
    const bytes = buildZip([
      ...docxEntries(paragraph('checked')),
      { name: 'word/document.xml', data: paragraph('smuggled'), method: 8, uncounted: true },
    ]);
    expect(await extractDocumentText(bytes, 'docx')).toBe('checked');
  });
});

it('keeps the text around pictures', async () => {
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const picture = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const bytes = buildZip([
    ...docxEntries(wordXml(`${text('Before')}${picture}${text('After')}`)),
    {
      name: 'word/_rels/document.xml.rels',
      data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/image" Target="media/image1.png"/></Relationships>`,
    },
    { name: 'word/media/image1.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  ]);
  expect((await extractDocumentText(bytes, 'docx')).split(/\s+/u)).toEqual(['Before', 'After']);
});
