import { AUTH_COOKIE, AppError, type MemberRole } from '@stratosfera/shared';
import type { RequestHandler } from 'express';
import { readCookie } from '../lib/cookies';
import { getAuth } from '../modules/auth/auth-context';
import { verifyAccessToken } from '../modules/auth/tokens';

export interface RequireAuthOptions {
  accessSecret: Uint8Array;
  now: () => Date;
}

/** Verifies the `stratosfera_at` JWT cookie and attaches `req.auth`. */
export function requireAuth({ accessSecret, now }: RequireAuthOptions): RequestHandler {
  return async (req, _res, next) => {
    const token = readCookie(req, AUTH_COOKIE.ACCESS);
    const ctx = token === undefined ? null : await verifyAccessToken(token, accessSecret, now());
    if (ctx === null) {
      throw new AppError('UNAUTHENTICATED', 'Authentication required');
    }
    req.auth = ctx;
    next();
  };
}

/** Allows the request only if the authenticated member holds one of `roles`. */
export function requireRole(...roles: readonly MemberRole[]): RequestHandler {
  return (req, _res, next) => {
    const { role } = getAuth(req);
    if (!roles.includes(role)) {
      throw new AppError('FORBIDDEN', 'You do not have permission to perform this action');
    }
    next();
  };
}
