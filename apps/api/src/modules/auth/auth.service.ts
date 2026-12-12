import { randomBytes, randomUUID } from 'node:crypto';
import { isUniqueViolation, prisma, withTenantContext, withUserContext } from '@stratosfera/db';
import {
  AppError,
  TRIAL_PLAN_TIER,
  computeTrialEndsAt,
  type LoginRequest,
  type MeResponse,
  type RegisterRequest,
} from '@stratosfera/shared';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '@stratosfera/shared/server';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import { writeAudit } from '../shared/audit';
import { defaultAiConfigData, toWorkspaceDto } from '../shared/dto';
import type { AuthContext } from './auth-context';
import {
  generateRefreshToken,
  hashRefreshToken,
  refreshTokenExpiry,
  signAccessToken,
} from './tokens';
import { ensureDefaultResource } from '../bookings/resources.service';

export interface RequestMeta {
  correlationId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
}

export type RefreshOutcome =
  { kind: 'rotated'; session: IssuedSession } | { kind: 'invalid' } | { kind: 'reuse_detected' };

export interface AuthServiceDeps {
  accessSecret: Uint8Array;
  now: () => Date;
  logger: Logger;
}

const SLUG_MAX_ATTEMPTS = 3;
const INVALID_CREDENTIALS = 'Invalid email or password';

/** ASCII slug from a workspace name; non-Latin names fall back to `workspace`. */
export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return base.length >= 2 ? base : 'workspace';
}

function slugSuffix(): string {
  // 6 base36 chars ≈ 31 bits of entropy.
  return BigInt(`0x${randomBytes(4).toString('hex')}`)
    .toString(36)
    .padStart(6, '0')
    .slice(-6);
}

const LockedRefreshRowSchema = z.object({
  id: z.string(),
  userId: z.string(),
  familyId: z.string(),
  expiresAt: z.date(),
  revokedAt: z.date().nullable(),
});

/** Thrown inside the rotation transaction to roll it back when a race is lost. */
class RotationRaceError extends Error {
  readonly familyId: string;
  readonly userId: string;

  constructor(familyId: string, userId: string) {
    super('Refresh token was rotated concurrently');
    this.name = 'RotationRaceError';
    this.familyId = familyId;
    this.userId = userId;
  }
}

export function createAuthService({ accessSecret, now, logger }: AuthServiceDeps) {
  async function issueSession(
    ctx: AuthContext,
    familyId: string,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    const issuedAt = now();
    const refreshToken = generateRefreshToken();
    // refresh_tokens is a global (non-tenant) table: no RLS context needed.
    await prisma.refreshToken.create({
      data: {
        userId: ctx.userId,
        tokenHash: hashRefreshToken(refreshToken),
        familyId,
        expiresAt: refreshTokenExpiry(issuedAt),
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      },
    });
    const accessToken = await signAccessToken(ctx, accessSecret, issuedAt);
    return { accessToken, refreshToken };
  }

  async function revokeFamily(familyId: string): Promise<number> {
    const result = await prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now() },
    });
    return result.count;
  }

  /** Reuse (or a lost rotation race): kill the whole family and log a security event. */
  async function handleReuse(
    userId: string,
    familyId: string,
    meta: RequestMeta,
  ): Promise<RefreshOutcome> {
    const revokedCount = await revokeFamily(familyId);
    logger.warn(
      {
        event: 'security.refresh_token_reuse',
        userId,
        familyId,
        revokedCount,
        correlationId: meta.correlationId,
        ipAddress: meta.ipAddress,
      },
      'refresh token reuse detected; token family revoked',
    );
    return { kind: 'reuse_detected' };
  }

  /** Oldest membership wins until workspace switching exists. */
  async function resolveMembership(userId: string): Promise<AuthContext | null> {
    const membership = await withUserContext(userId, (tx) =>
      tx.tenantMember.findFirst({
        where: { userId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { tenantId: true, role: true },
      }),
    );
    return membership === null
      ? null
      : { userId, tenantId: membership.tenantId, role: membership.role };
  }

  async function loadMe(ctx: AuthContext): Promise<MeResponse> {
    const user = await prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { id: true, email: true, fullName: true, isActive: true },
    });
    if (!user?.isActive) {
      throw new AppError('UNAUTHENTICATED', 'Authentication required');
    }
    const { tenant, member } = await withTenantContext(ctx.tenantId, async (tx) => ({
      tenant: await tx.tenant.findUnique({ where: { id: ctx.tenantId } }),
      member: await tx.tenantMember.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: ctx.userId } },
        select: { role: true },
      }),
    }));
    if (tenant === null || member === null) {
      throw new AppError('UNAUTHENTICATED', 'Authentication required');
    }
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName },
      tenant: toWorkspaceDto(tenant),
      role: member.role,
    };
  }

  async function createWorkspace(
    input: RegisterRequest,
    passwordHash: string,
    meta: RequestMeta,
  ): Promise<AuthContext> {
    const tenantId = randomUUID();
    const slug = `${slugify(input.workspaceName)}-${slugSuffix()}`;
    // Single transaction: user + tenant + trial subscription + owner membership +
    // AI config + default booking resource + audit
    // either all commit or none do (no orphaned users on failure).
    return withTenantContext(tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { email: input.email, passwordHash, fullName: input.fullName },
        select: { id: true },
      });
      await tx.tenant.create({ data: { id: tenantId, name: input.workspaceName, slug } });
      await tx.subscription.create({
        data: {
          tenantId,
          plan: TRIAL_PLAN_TIER,
          status: 'TRIALING',
          trialEndsAt: computeTrialEndsAt(now()),
        },
      });
      await tx.tenantMember.create({ data: { tenantId, userId: user.id, role: 'OWNER' } });
      await tx.aiConfig.create({ data: defaultAiConfigData(tenantId) });
      await ensureDefaultResource(tx, tenantId);
      await writeAudit(tx, {
        tenantId,
        actorUserId: user.id,
        action: 'workspace.registered',
        resourceType: 'tenant',
        resourceId: tenantId,
        correlationId: meta.correlationId,
      });
      return { userId: user.id, tenantId, role: 'OWNER' };
    });
  }

  return {
    async register(
      input: RegisterRequest,
      meta: RequestMeta,
    ): Promise<{ session: IssuedSession; me: MeResponse }> {
      const passwordHash = await hashPassword(input.password);
      for (let attempt = 1; attempt <= SLUG_MAX_ATTEMPTS; attempt += 1) {
        let ctx: AuthContext;
        try {
          ctx = await createWorkspace(input, passwordHash, meta);
        } catch (err: unknown) {
          if (isUniqueViolation(err, 'email')) {
            throw new AppError('CONFLICT', 'An account with this email already exists', {
              fieldErrors: { email: ['An account with this email already exists'] },
            });
          }
          if (isUniqueViolation(err, 'slug')) {
            logger.warn({ attempt, correlationId: meta.correlationId }, 'tenant slug collision');
            continue;
          }
          throw err;
        }
        const session = await issueSession(ctx, randomUUID(), meta);
        return { session, me: await loadMe(ctx) };
      }
      throw new AppError('CONFLICT', 'Could not allocate a workspace address, please retry');
    },

    async login(
      input: LoginRequest,
      meta: RequestMeta,
    ): Promise<{ session: IssuedSession; me: MeResponse }> {
      const user = await prisma.user.findUnique({
        where: { email: input.email },
        select: { id: true, passwordHash: true, isActive: true },
      });
      // Always run scrypt so response time does not reveal whether the email exists.
      const passwordOk = await verifyPassword(
        input.password,
        user?.passwordHash ?? DUMMY_PASSWORD_HASH,
      );
      if (user === null || !passwordOk || !user.isActive) {
        throw new AppError('AUTH_INVALID_CREDENTIALS', INVALID_CREDENTIALS);
      }
      const ctx = await resolveMembership(user.id);
      if (ctx === null) {
        throw new AppError('AUTH_INVALID_CREDENTIALS', INVALID_CREDENTIALS);
      }
      const session = await issueSession(ctx, randomUUID(), meta);
      return { session, me: await loadMe(ctx) };
    },

    /**
     * Rotation with reuse detection. The presented token's row is locked with
     * SELECT ... FOR UPDATE, so concurrent refreshes of the same token are
     * serialized: exactly one rotates, every other one observes `revoked_at`
     * and is treated as reuse (which revokes the whole family).
     */
    async refresh(rawToken: string, meta: RequestMeta): Promise<RefreshOutcome> {
      const tokenHash = hashRefreshToken(rawToken);
      const current = now();

      type TxResult =
        | { kind: 'invalid' }
        | { kind: 'reuse'; userId: string; familyId: string }
        | { kind: 'rotated'; userId: string; familyId: string; nextToken: string };

      let txResult: TxResult;
      try {
        txResult = await prisma.$transaction(async (tx): Promise<TxResult> => {
          const rows = await tx.$queryRaw<unknown[]>`
            SELECT id, user_id AS "userId", family_id AS "familyId",
                   expires_at AS "expiresAt", revoked_at AS "revokedAt"
            FROM refresh_tokens
            WHERE token_hash = ${tokenHash}
            FOR UPDATE`;
          const row = LockedRefreshRowSchema.array().max(1).parse(rows)[0];
          if (row === undefined) return { kind: 'invalid' };
          if (row.revokedAt !== null) {
            return { kind: 'reuse', userId: row.userId, familyId: row.familyId };
          }
          if (row.expiresAt.getTime() <= current.getTime()) return { kind: 'invalid' };

          const nextToken = generateRefreshToken();
          const replacement = await tx.refreshToken.create({
            data: {
              userId: row.userId,
              tokenHash: hashRefreshToken(nextToken),
              familyId: row.familyId,
              expiresAt: refreshTokenExpiry(current),
              userAgent: meta.userAgent,
              ipAddress: meta.ipAddress,
            },
            select: { id: true },
          });
          // Defence in depth: conditional update must hit exactly the locked row.
          const revoked = await tx.refreshToken.updateMany({
            where: { id: row.id, revokedAt: null },
            data: { revokedAt: current, replacedByTokenId: replacement.id },
          });
          if (revoked.count !== 1) throw new RotationRaceError(row.familyId, row.userId);

          return { kind: 'rotated', userId: row.userId, familyId: row.familyId, nextToken };
        });
      } catch (err: unknown) {
        if (!(err instanceof RotationRaceError)) throw err;
        // The transaction rolled back; revoke outside it so the revocation sticks.
        return handleReuse(err.userId, err.familyId, meta);
      }

      if (txResult.kind === 'reuse') {
        return handleReuse(txResult.userId, txResult.familyId, meta);
      }
      if (txResult.kind === 'invalid') return { kind: 'invalid' };

      const user = await prisma.user.findUnique({
        where: { id: txResult.userId },
        select: { isActive: true },
      });
      // Role/tenant are re-read from the DB on every rotation (never trusted from the old JWT).
      const ctx = user?.isActive === true ? await resolveMembership(txResult.userId) : null;
      if (ctx === null) {
        await revokeFamily(txResult.familyId);
        return { kind: 'invalid' };
      }
      const accessToken = await signAccessToken(ctx, accessSecret, current);
      return { kind: 'rotated', session: { accessToken, refreshToken: txResult.nextToken } };
    },

    /** Revokes the presented token's whole family. Idempotent. */
    async logout(rawToken: string | undefined): Promise<void> {
      if (rawToken === undefined) return;
      const row = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashRefreshToken(rawToken) },
        select: { familyId: true },
      });
      if (row !== null) await revokeFamily(row.familyId);
    },

    me: loadMe,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
