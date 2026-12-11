import { createHash, randomBytes } from 'node:crypto';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  MemberRoleSchema,
  REFRESH_TOKEN_TTL_SECONDS,
} from '@stratosfera/shared';
import { SignJWT, errors as joseErrors, jwtVerify } from 'jose';
import { z } from 'zod';
import type { AuthContext } from './auth-context';

const ISSUER = 'stratosfera-api';
const AUDIENCE = 'stratosfera-web';

const AccessClaimsSchema = z.object({
  sub: z.uuid(),
  tid: z.uuid(),
  role: MemberRoleSchema,
});

export async function signAccessToken(
  ctx: AuthContext,
  secret: Uint8Array,
  now: Date,
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ tid: ctx.tenantId, role: ctx.role })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(ctx.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ACCESS_TOKEN_TTL_SECONDS)
    .sign(secret);
}

/** Returns the auth context, or `null` for any invalid/expired/tampered token. */
export async function verifyAccessToken(
  token: string,
  secret: Uint8Array,
  now: Date,
): Promise<AuthContext | null> {
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
      currentDate: now,
    });
    const claims = AccessClaimsSchema.safeParse(payload);
    if (!claims.success) return null;
    return { userId: claims.data.sub, tenantId: claims.data.tid, role: claims.data.role };
  } catch (err: unknown) {
    // Only token-validation failures mean "unauthenticated"; anything else is a bug.
    if (err instanceof joseErrors.JOSEError) return null;
    throw err;
  }
}

export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function refreshTokenExpiry(now: Date): Date {
  return new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);
}
