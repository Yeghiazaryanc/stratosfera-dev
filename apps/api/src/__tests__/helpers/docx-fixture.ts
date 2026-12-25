import { type ZipEntry, buildZip } from './zip-fixture';

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export function wordXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`;
}

/** A Word package around the given main part (raw, so tests can make it hostile). */
export function docxEntries(document: Buffer | string): ZipEntry[] {
  return [
    {
      name: '[Content_Types].xml',
      data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    { name: 'word/document.xml', data: document, method: 8 },
  ];
}

export function buildDocx(paragraphs: readonly string[]): Buffer {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  return buildZip(docxEntries(wordXml(body)));
}
