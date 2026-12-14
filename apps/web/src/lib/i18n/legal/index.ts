import type { ActiveLocale } from '../config';
import { legalEn } from './en';
import { legalHy } from './hy';
import type { LegalDocuments } from './types';

export type { LegalBullet, LegalDocument, LegalDocuments, LegalSection } from './types';

export const LEGAL_DOCUMENTS: Readonly<Record<ActiveLocale, LegalDocuments>> = {
  en: legalEn,
  hy: legalHy,
};
