import { prisma, withTenantContext, withUserContext } from '@stratosfera/db';
import {
  AppError,
  type LanguageCode,
  LanguageCodeSchema,
  PASSWORD_RESET_TOKEN_TTL_SECONDS,
  type PasswordResetJobPayload,
  type ResetPasswordInput,
} from '@stratosfera/shared';
import { hashPassword } from '@stratosfera/shared/server';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import { passwordResetEmail } from '../notifications/email-messages';
import { EmailDeliveryError, type EmailProvider } from '../notifications/email-provider';
import type { RequestMeta } from './auth.service';
import { generateOpaqueToken, sha256Hex } from './tokens';
import { lockUserSessions } from './user-lock';

export interface PasswordResetServiceDeps {
  emailProvider: EmailProvider;
  webOrigin: string;
  logger: Logger;
  now: () => Date;
}

export type PasswordResetRequestOutcome =
  { status: 'sent'; emailId: string } | { status: 'skipped'; reason: 'no_active_user' };

export const INVALID_OR_EXPIRED_TOKEN_MESSAGE =
  'This password reset link is invalid or has expired. Please request a new one.';

const ConsumedTokenRowSchema = z.object({ userId: z.uuid() });

/** Pure: the absolute reset link embedded in the email. */
export function buildResetUrl(webOrigin: string, rawToken: string): string {
  const url = new URL('/reset-password', webOrigin);
  url.searchParams.set('token', rawToken);
  return url.toString();
}

/** Email locale for a user without a UI-locale hint: their oldest workspace's language. */
async function workspaceLanguage(userId: string): Promise<LanguageCode | null> {
  const membership = await withUserContext(userId, (tx) =>
    tx.tenantMember.findFirst({
      where: { userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { tenantId: true },
    }),
  );
  if (membership === null) return null;
  const tenant = await withTenantContext(membership.tenantId, (tx) =>
    tx.tenant.findUnique({
      where: { id: membership.tenantId },
      select: { defaultLanguage: true },
    }),
  );
  const parsed = LanguageCodeSchema.safeParse(tenant?.defaultLanguage);
  return parsed.success ? parsed.data : null;
}

export function createPasswordResetService(deps: PasswordResetServiceDeps) {
  const { logger, now } = deps;

  return {
    /**
     * Worker side of POST /auth/forgot-password: issues a fresh single-use
     * token (invalidating older unused ones) and emails the link. Never logs
     * the email address or the raw token.
     */
    async requestReset(job: PasswordResetJobPayload): Promise<PasswordResetRequestOutcome> {
      const logContext = { userId: job.userId, correlationId: job.correlationId };
      if (job.userId === null) return { status: 'skipped', reason: 'no_active_user' };
      const userId = job.userId;

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, isActive: true },
      });
      if (!user?.isActive) {
        logger.info(logContext, 'password reset skipped: user missing or inactive');
        return { status: 'skipped', reason: 'no_active_user' };
      }

      const issuedAt = now();
      const rawToken = generateOpaqueToken();
      // password_reset_tokens is a global (pre-auth) table: no RLS context needed.
      await prisma.$transaction(async (tx) => {
        await tx.passwordResetToken.deleteMany({
          where: { userId, OR: [{ usedAt: null }, { expiresAt: { lte: issuedAt } }] },
        });
        await tx.passwordResetToken.create({
          data: {
            userId,
            tokenHash: sha256Hex(rawToken),
            expiresAt: new Date(issuedAt.getTime() + PASSWORD_RESET_TOKEN_TTL_SECONDS * 1000),
          },
        });
      });

      const locale = job.locale ?? (await workspaceLanguage(userId)) ?? 'en';
      const email = passwordResetEmail(locale, {
        resetUrl: buildResetUrl(deps.webOrigin, rawToken),
        expiresInMinutes: PASSWORD_RESET_TOKEN_TTL_SECONDS / 60,
      });
      // Strictly outside any transaction.
      try {
        const sent = await deps.emailProvider.send({ to: user.email, ...email });
        logger.info({ ...logContext, locale, emailId: sent.id }, 'password reset email sent');
        return { status: 'sent', emailId: sent.id };
      } catch (err: unknown) {
        if (err instanceof EmailDeliveryError) {
          logger.warn(
            { ...logContext, err: { code: err.code, status: err.status } },
            'password reset email failed',
          );
        }
        throw err;
      }
    },

    /**
     * Consumes the token atomically (the conditional UPDATE lets exactly one
     * concurrent request win), sets the new password and revokes every
     * refresh token of the user, all in one transaction.
     */
    async resetPassword(input: ResetPasswordInput, meta: RequestMeta): Promise<void> {
      const tokenHash = sha256Hex(input.token);
      // scrypt runs before the transaction so it never holds a connection / row lock.
      const passwordHash = await hashPassword(input.password);
      const current = now();

      const { userId, revokedCount } = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<unknown[]>`
          UPDATE password_reset_tokens
          SET used_at = NOW()
          WHERE token_hash = ${tokenHash}
            AND used_at IS NULL
            AND expires_at > NOW()
          RETURNING user_id AS "userId"`;
        const row = ConsumedTokenRowSchema.array().max(1).parse(rows)[0];
        if (row === undefined) {
          throw new AppError('INVALID_OR_EXPIRED_TOKEN', INVALID_OR_EXPIRED_TOKEN_MESSAGE);
        }
        // Waits for logins and refreshes in flight, so the revocation sees their tokens.
        await lockUserSessions(tx, row.userId);
        await tx.user.update({ where: { id: row.userId }, data: { passwordHash } });
        const revoked = await tx.refreshToken.updateMany({
          where: { userId: row.userId, revokedAt: null },
          data: { revokedAt: current },
        });
        return { userId: row.userId, revokedCount: revoked.count };
      });

      logger.info(
        {
          event: 'security.password_reset',
          userId,
          revokedCount,
          correlationId: meta.correlationId,
          ipAddress: meta.ipAddress,
        },
        'password reset completed; all sessions revoked',
      );
    },
  };
}

export type PasswordResetService = ReturnType<typeof createPasswordResetService>;
