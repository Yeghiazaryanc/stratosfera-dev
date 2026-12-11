import type { Request } from 'express';

/** Reads a string cookie set by cookie-parser without touching untyped `req.cookies`. */
export function readCookie(req: Request, name: string): string | undefined {
  const jar: unknown = req.cookies;
  if (typeof jar !== 'object' || jar === null) return undefined;
  const value: unknown = Reflect.get(jar, name);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
