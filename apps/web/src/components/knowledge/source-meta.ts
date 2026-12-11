import type { KnowledgeSourceType } from '@stratosfera/shared';

export const SOURCE_TYPE_LABEL: Readonly<Record<KnowledgeSourceType, string>> = {
  FAQ: 'FAQ',
  MANUAL: 'Text / Policy',
  PDF: 'PDF',
  DOCX: 'Word',
  URL: 'Web page',
};
