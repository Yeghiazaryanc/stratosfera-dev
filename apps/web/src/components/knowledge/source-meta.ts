import type { KnowledgeSourceType } from '@stratosfera/shared';
import type { Dictionary } from '@/lib/i18n/dictionaries';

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
  }
}
