import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_COOKIE,
  REFRESH_TOKEN_TTL_SECONDS,
} from '@stratosfera/shared';
import type { CookieOptions, Response } from 'express';

export const REFRESH_COOKIE_PATH = '/api/v1/auth';

function baseOptions(secure: boolean, path: string): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure, path };
}

export function setSessionCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
  secure: boolean,
): void {
  res.cookie(AUTH_COOKIE.ACCESS, tokens.accessToken, {
    ...baseOptions(secure, '/'),
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.cookie(AUTH_COOKIE.REFRESH, tokens.refreshToken, {
    ...baseOptions(secure, REFRESH_COOKIE_PATH),
    maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
  });
}

export function clearSessionCookies(res: Response, secure: boolean): void {
  res.clearCookie(AUTH_COOKIE.ACCESS, baseOptions(secure, '/'));
  res.clearCookie(AUTH_COOKIE.REFRESH, baseOptions(secure, REFRESH_COOKIE_PATH));
}
