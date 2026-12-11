import type { KnowledgeSourceType } from '@stratosfera/shared';
import type { Dictionary } from '@/lib/i18n/dictionaries';

/** Host of an imported page for compact display (`www.` stripped). */
export function sourceHost(sourceUrl: string): string {
  return URL.canParse(sourceUrl) ? new URL(sourceUrl).hostname.replace(/^www\./u, '') : sourceUrl;
}

export function sourceTypeLabel(type: KnowledgeSourceType, t: Dictionary): string {
  switch (type) {
    case 'FAQ':
      return 'FAQ';
    case 'PDF':
      return 'PDF';
    case 'MANUAL':
      return t.knowledge.typeManual;
    case 'DOCX':
      return t.knowledge.typeDocx;
    case 'URL':
      return t.knowledge.typeUrl;
    case 'SPREADSHEET':
      return t.knowledge.typeSpreadsheet;
  }
}
