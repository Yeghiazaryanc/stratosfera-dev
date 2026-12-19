import { describe, expect, it } from 'vitest';
import {
  ACTIVE_LOCALES,
  DEFAULT_LOCALE,
  PLANNED_LOCALES,
  getLocaleDirection,
  parseLocale,
} from '../config';
import { getDictionary, withFallback } from '../dictionaries';
import { en } from '../dictionaries/en';
import { hy } from '../dictionaries/hy';
import { fmt } from '../format';
import {
  formatDate,
  formatDateTime,
  formatDayMonth,
  formatShortDate,
  formatTime,
  formatWeekdayDayMonth,
} from '../date-format';
import { LEGAL_DOCUMENTS } from '../legal';
import { formatMoney, formatNumber } from '../number';

/** Every leaf string as `[dotted.path, value]`, sorted by path. */
function entries(value: unknown, prefix = ''): [string, string][] {
  if (typeof value === 'string') return [[prefix, value]];
  if (typeof value !== 'object' || value === null) return [[`${prefix}<${typeof value}>`, '']];
  return Object.entries(value)
    .flatMap(([k, v]) => entries(v, prefix === '' ? k : `${prefix}.${k}`))
    .sort(([a], [b]) => a.localeCompare(b));
}

function keyPaths(value: unknown): string[] {
  return entries(value).map(([path]) => path);
}

function placeholders(s: string): string[] {
  return [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort();
}

describe('dictionaries', () => {
  it('en and hy have identical key sets', () => {
    expect(keyPaths(hy)).toEqual(keyPaths(en));
  });

  it('hy has no empty strings and keeps every {placeholder} of en', () => {
    const enValues = new Map(entries(en));
    for (const [path, value] of entries(hy)) {
      expect(value.trim(), path).not.toBe('');
      expect(placeholders(value), path).toEqual(placeholders(enValues.get(path) ?? ''));
    }
  });

  it('falls back to en for keys missing in a partial locale', () => {
    const partial = { common: { cancel: 'Annuler' } };
    const merged = withFallback(en, partial);
    expect(merged.common.cancel).toBe('Annuler');
    expect(merged.common.retry).toBe(en.common.retry);
    expect(merged.landing.hero.title).toBe(en.landing.hero.title);
    expect(keyPaths(merged)).toEqual(keyPaths(en));
  });

  it('resolves every active locale', () => {
    for (const locale of ACTIVE_LOCALES) expect(getDictionary(locale).nav.dashboard).toBeTruthy();
    expect(getDictionary('hy').nav.dashboard).toBe(hy.nav.dashboard);
  });
});

describe('legal documents', () => {
  it('privacy and terms have the same sections in en and hy', () => {
    for (const doc of ['privacy', 'terms'] as const) {
      const ids = (locale: 'en' | 'hy') => LEGAL_DOCUMENTS[locale][doc].sections.map((s) => s.id);
      expect(ids('hy')).toEqual(ids('en'));
    }
  });

  it('privacy includes the verification-critical disclosures', () => {
    const ids = LEGAL_DOCUMENTS.en.privacy.sections.map((s) => s.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'google-limited-use',
        'meta-data-deletion',
        'subprocessors',
        'gdpr-rights',
        'retention',
      ]),
    );
    const google = LEGAL_DOCUMENTS.en.privacy.sections.find((s) => s.id === 'google-limited-use');
    expect(JSON.stringify(google)).toContain('Limited Use');
  });

  it('terms include trial, billing and plan limits', () => {
    const text = JSON.stringify(LEGAL_DOCUMENTS.en.terms);
    expect(text).toContain('Paddle');
    expect(text).toContain('7-day');
    expect(text).toContain('15,000');
  });
});

describe('locale config', () => {
  it('derives text direction', () => {
    expect(getLocaleDirection('ar')).toBe('rtl');
    expect(getLocaleDirection('en')).toBe('ltr');
    expect(getLocaleDirection('hy')).toBe('ltr');
  });

  it('parses cookie values safely', () => {
    expect(parseLocale('hy')).toBe('hy');
    expect(parseLocale(' HY ')).toBe('hy');
    expect(parseLocale(undefined)).toBe(DEFAULT_LOCALE);
    expect(parseLocale('ar')).toBe(DEFAULT_LOCALE); // planned, not active yet
    expect(parseLocale('<script>')).toBe(DEFAULT_LOCALE);
    expect(PLANNED_LOCALES).toContain('ar');
  });

  it('interpolates placeholders', () => {
    expect(fmt('{n} of {total}', { n: 2, total: 4 })).toBe('2 of 4');
    expect(fmt('Hi {missing}', {})).toBe('Hi {missing}');
  });
});

describe('deterministic number formatting', () => {
  it('groups digits per locale without Intl', () => {
    expect(formatNumber('en', 1234567)).toBe('1,234,567');
    expect(formatNumber('hy', 1234567)).toBe('1 234 567');
    expect(formatNumber('en', 12.5, 1)).toBe('12.5');
    expect(formatNumber('hy', 12.5, 1)).toBe('12,5');
    expect(formatNumber('en', 12, 1)).toBe('12');
    expect(formatNumber('en', Number.NaN)).toBe('0');
    expect(formatMoney('en', 1250, 'USD')).toBe('$1,250');
    expect(formatMoney('hy', 48750, 'AMD')).toBe('48 750 ֏');
  });
});

describe('date-format (locale-safe, SSR-stable)', () => {
  const TZ = { timeZone: 'Asia/Yerevan' };
  // Saturday 2026-12-19 14:00 in Yerevan (UTC+4).
  const AFTERNOON = '2026-12-19T10:00:00.000Z';
  // Saturday 2026-12-19 00:00 in Yerevan.
  const MIDNIGHT = '2026-12-18T20:00:00.000Z';
  const CYRILLIC = /[\u0400-\u04FF]/;
  const LATIN_MONTH = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/;

  it('formats Armenian deterministically with Armenian short months and 24h time', () => {
    expect(formatDate('hy', AFTERNOON, TZ)).toBe('19 դկտ 2026');
    expect(formatDateTime('hy', AFTERNOON, TZ)).toBe('19 դկտ 2026, 14:00');
    expect(formatTime('hy', AFTERNOON, TZ)).toBe('14:00');
    expect(formatDayMonth('hy', AFTERNOON, TZ)).toBe('19 դկտ');
    expect(formatWeekdayDayMonth('hy', AFTERNOON, TZ)).toBe('Շբթ, 19 դկտ');
    expect(formatShortDate('hy', AFTERNOON, TZ)).toBe('19.12.2026');
  });

  it('never leaks Cyrillic or Latin month names into Armenian output', () => {
    for (let month = 0; month < 12; month += 1) {
      const iso = new Date(Date.UTC(2026, month, 15, 8, 30)).toISOString();
      for (const out of [
        formatDate('hy', iso, TZ),
        formatDateTime('hy', iso, TZ),
        formatDayMonth('hy', iso, TZ),
        formatWeekdayDayMonth('hy', iso, TZ),
      ]) {
        expect(out).not.toMatch(CYRILLIC);
        expect(out).not.toMatch(LATIN_MONTH);
        expect(out).toMatch(/[\u0531-\u0587]/);
      }
    }
    expect(formatDate('hy', '2026-01-05T08:00:00Z', TZ)).toBe('5 հնվ 2026');
    expect(formatDate('hy', '2026-08-05T08:00:00Z', TZ)).toBe('5 օգս 2026');
  });

  it('renders midnight as 00:00, never 24:00', () => {
    expect(formatTime('hy', MIDNIGHT, TZ)).toBe('00:00');
    expect(formatTime('en', MIDNIGHT, { ...TZ, hourCycle: 'h23' })).toBe('00:00');
  });

  it('formats English with an explicit en-US locale', () => {
    expect(formatDate('en', AFTERNOON, TZ)).toBe('Dec 19, 2026');
    expect(formatDateTime('en', AFTERNOON, TZ)).toBe('Dec 19, 2026, 2:00 PM');
    expect(formatTime('en', AFTERNOON, { ...TZ, hourCycle: 'h23' })).toBe('14:00');
    expect(formatDayMonth('en', AFTERNOON, TZ)).toBe('Dec 19');
    expect(formatWeekdayDayMonth('en', AFTERNOON, TZ)).toBe('Sat, Dec 19');
    expect(formatDateTime('en', AFTERNOON, TZ)).not.toMatch(CYRILLIC);
  });

  it('returns an empty string for invalid dates instead of throwing', () => {
    for (const locale of ['en', 'hy'] as const) {
      expect(formatDate(locale, 'not-a-date')).toBe('');
      expect(formatDateTime(locale, new Date(Number.NaN))).toBe('');
      expect(formatTime(locale, '')).toBe('');
    }
  });
});
