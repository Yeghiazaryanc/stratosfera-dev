import type { ActiveLocale } from '../config';
import { type Dictionary, en } from './en';
import { hy } from './hy';

export type { Dictionary } from './en';

type DeepPartial<T> = T extends string ? T : { readonly [K in keyof T]?: DeepPartial<T[K]> };

/** A locale under translation may ship only part of the keys. */
export type PartialDictionary = DeepPartial<Dictionary>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep-merges a (possibly partial) locale over the English base so a missing
 * key renders English instead of `undefined`. The output shape is always the
 * base shape: unknown keys in `partial` are ignored.
 *
 * The `as T` casts are sound: each branch returns a value structurally built
 * from `base` itself (a string where `base` is a string, an object with
 * exactly `base`'s keys otherwise) — TypeScript cannot follow that recursion.
 */
export function withFallback<T>(base: T, partial: unknown): T {
  if (typeof base === 'string') return (typeof partial === 'string' ? partial : base) as T;
  if (!isRecord(base) || !isRecord(partial)) return base;
  const out: Record<string, unknown> = {};
  for (const [key, baseValue] of Object.entries(base)) {
    out[key] = withFallback(baseValue, partial[key]);
  }
  return out as T;
}

const DICTIONARIES: Readonly<Record<ActiveLocale, Dictionary>> = {
  en,
  hy: withFallback<Dictionary>(en, hy),
};

export function getDictionary(locale: ActiveLocale): Dictionary {
  return DICTIONARIES[locale];
}
