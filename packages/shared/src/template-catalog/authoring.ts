import type { BusinessHours, DayHours } from '../business-hours';
import { KB_DOCUMENT_VERSION, type KbDocument, type KbLine, type KbSection } from '../kb-document';
import type { CatalogPrice } from './schema';

/** Tiny data-authoring helpers for `./data/*` (no business logic). */

export const FREE: CatalogPrice = { kind: 'free' };
export const UNSET: CatalogPrice = { kind: 'unset' };
export function amd(amountAmd: number): CatalogPrice {
  return { kind: 'fixed', amountAmd };
}

export function fact(id: string, text: string): KbLine {
  return { id, text, kind: 'fact', enabled: true };
}

/** Promotional line: always seeded DISABLED until the owner enables it. */
export function promo(id: string, text: string): KbLine {
  return { id, text, kind: 'promo', enabled: false };
}

export function section(id: string, heading: string, lines: KbLine[]): KbSection {
  return { id, heading, lines };
}

export function kb(...sections: KbSection[]): KbDocument {
  return { version: KB_DOCUMENT_VERSION, sections };
}

export const CLOSED: DayHours = { enabled: false, open: '09:00', close: '18:00' };

export function open(openAt: string, closeAt: string): DayHours {
  return { enabled: true, open: openAt, close: closeAt };
}

export function week(weekdays: DayHours, sat: DayHours, sun: DayHours): BusinessHours {
  return { mon: weekdays, tue: weekdays, wed: weekdays, thu: weekdays, fri: weekdays, sat, sun };
}
