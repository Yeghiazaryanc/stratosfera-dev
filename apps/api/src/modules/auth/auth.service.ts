import { createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import {
  type Prisma,
  isUniqueViolation,
  prisma,
  withTenantContext,
  withUserContext,
} from '@stratosfera/db';
import {
  AppError,
  TRIAL_PLAN_TIER,
  computeTrialEndsAt,
  type LoginRequest,
  type MeResponse,
  type RegisterRequest,
} from '@stratosfera/shared';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '@stratosfera/shared/server';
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
import { lockUserSessions } from './user-lock';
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
  | { kind: 'rotated'; session: IssuedSession }
  | { kind: 'invalid' }
  | { kind: 'reuse_detected' }
  | { kind: 'throttled' };

/** How long a just-rotated refresh token is still accepted. */
export const REFRESH_GRACE_SECONDS = 10;
/** Extra rotations per family inside that window (each one adds a row). */
export const REFRESH_GRACE_MAX_ROTATIONS = 5;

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

export function createAuthService({ accessSecret, now, logger }: AuthServiceDeps) {
  const accountRefKey = Buffer.from(
    hkdfSync('sha256', accessSecret, Buffer.alloc(0), 'stratosfera-login-account-ref-v1', 32),
  );

  function accountRef(email: string): string {
    return createHmac('sha256', accountRefKey).update(email).digest('hex').slice(0, 16);
  }

  /**
   * Starts a new token family. `verifiedPasswordHash` is the hash the caller has
   * just checked: if a password reset committed since then, no session is issued.
   */
  async function issueSession(
    ctx: AuthContext,
    verifiedPasswordHash: string,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    const refreshToken = generateRefreshToken();
    // refresh_tokens is a global (non-tenant) table: no RLS context needed.
    const issuedAt = await prisma.$transaction(async (tx) => {
      const user = await lockUserSessions(tx, ctx.userId);
      if (user?.isActive !== true || user.passwordHash !== verifiedPasswordHash) {
        throw new AppError('AUTH_INVALID_CREDENTIALS', INVALID_CREDENTIALS);
      }
      const current = now();
      await tx.refreshToken.create({
        data: {
          userId: ctx.userId,
          tokenHash: hashRefreshToken(refreshToken),
          familyId: randomUUID(),
          expiresAt: refreshTokenExpiry(current),
          userAgent: meta.userAgent,
          ipAddress: meta.ipAddress,
        },
      });
      return current;
    });
    const accessToken = await signAccessToken(ctx, accessSecret, issuedAt);
    return { accessToken, refreshToken };
  }

  /** The caller holds the user lock (`lockUserSessions`). */
  async function revokeFamily(
    tx: Prisma.TransactionClient,
    userId: string,
    familyId: string,
  ): Promise<number> {
    const result = await tx.refreshToken.updateMany({
      // `userId` lets every family query use the (user_id, family_id) index.
      where: { userId, familyId, revokedAt: null },
      data: { revokedAt: now() },
    });
    return result.count;
  }

  async function revokeFamilyLocked(userId: string, familyId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await lockUserSessions(tx, userId);
      await revokeFamily(tx, userId, familyId);
    });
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
        const session = await issueSession(ctx, passwordHash, meta);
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
      const ctx =
        user !== null && passwordOk && user.isActive ? await resolveMembership(user.id) : null;
      if (user === null || ctx === null) {
        logger.warn(
          {
            event: 'security.login_failed',
            // Keyed hash: groups attempts on one account without revealing the address.
            accountRef: accountRef(input.email),
            correlationId: meta.correlationId,
            ipAddress: meta.ipAddress,
          },
          'login failed',
        );
        throw new AppError('AUTH_INVALID_CREDENTIALS', INVALID_CREDENTIALS);
      }
      const session = await issueSession(ctx, user.passwordHash, meta);
      return { session, me: await loadMe(ctx) };
    },

    /**
     * Rotation with reuse detection. All refreshes of one user are serialized,
     * and a family never has more than one live token.
     *
     * Replaying a token revokes the family, except shortly after it was rotated
     * (two tabs, or a response lost on the way): then the family's live token is
     * rotated instead. If a thief does that, the victim's own token is replaced,
     * so the victim's next refresh still exposes the theft.
     */
    async refresh(rawToken: string, meta: RequestMeta): Promise<RefreshOutcome> {
      const tokenHash = hashRefreshToken(rawToken);
      const owner = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { userId: true },
      });
      if (owner === null) return { kind: 'invalid' };
      const { userId } = owner;

      type TxResult =
        | { kind: 'invalid' }
        | { kind: 'throttled'; familyId: string }
        | { kind: 'reuse'; familyId: string; revokedCount: number }
        | {
            kind: 'rotated';
            familyId: string;
            nextToken: string;
            rotatedAt: Date;
            grace: boolean;
          };

      const txResult = await prisma.$transaction(async (tx): Promise<TxResult> => {
        const user = await lockUserSessions(tx, userId);
        // Read after the lock: a concurrent request may just have changed the token.
        const presented = await tx.refreshToken.findUnique({
          where: { tokenHash },
          select: {
            id: true,
            familyId: true,
            expiresAt: true,
            revokedAt: true,
            replacedByTokenId: true,
          },
        });
        if (user === null || presented === null) return { kind: 'invalid' };
        const { familyId } = presented;
        // Taken after the lock too, so queued requests see times in lock order.
        const current = now();
        if (!user.isActive) {
          await revokeFamily(tx, userId, familyId);
          return { kind: 'invalid' };
        }

        let liveTokenId = presented.id;
        const grace = presented.revokedAt !== null;
        if (presented.revokedAt !== null) {
          const graceStart = new Date(current.getTime() - REFRESH_GRACE_SECONDS * 1000);
          // Only a ROTATED token gets grace; logout and password reset set no successor.
          if (presented.replacedByTokenId === null || presented.revokedAt < graceStart) {
            const revokedCount = await revokeFamily(tx, userId, familyId);
            return { kind: 'reuse', familyId, revokedCount };
          }
          const live = await tx.refreshToken.findFirst({
            where: { userId, familyId, revokedAt: null, expiresAt: { gt: current } },
            select: { id: true },
          });
          if (live === null) return { kind: 'invalid' };
          const recentRotations = await tx.refreshToken.count({
            where: {
              userId,
              familyId,
              replacedByTokenId: { not: null },
              revokedAt: { gte: graceStart },
            },
          });
          // The first rotation in the window is the regular one.
          if (recentRotations > REFRESH_GRACE_MAX_ROTATIONS) return { kind: 'throttled', familyId };
          liveTokenId = live.id;
        } else if (presented.expiresAt <= current) {
          return { kind: 'invalid' };
        }

        const nextToken = generateRefreshToken();
        const replacement = await tx.refreshToken.create({
          data: {
            userId,
            tokenHash: hashRefreshToken(nextToken),
            familyId,
            expiresAt: refreshTokenExpiry(current),
            userAgent: meta.userAgent,
            ipAddress: meta.ipAddress,
          },
          select: { id: true },
        });
        const rotated = await tx.refreshToken.updateMany({
          where: { id: liveTokenId, revokedAt: null },
          data: { revokedAt: current, replacedByTokenId: replacement.id },
        });
        // Unreachable while every writer holds the user lock; rolls back if one does not.
        if (rotated.count !== 1) throw new Error('Refresh token changed under the user lock');
        return { kind: 'rotated', familyId, nextToken, rotatedAt: current, grace };
      });

      const logContext = { userId, correlationId: meta.correlationId, ipAddress: meta.ipAddress };
      switch (txResult.kind) {
        case 'invalid':
          return { kind: 'invalid' };
        case 'throttled':
          logger.warn(
            {
              event: 'security.refresh_grace_exhausted',
              familyId: txResult.familyId,
              ...logContext,
            },
            'too many refreshes with rotated tokens; session kept',
          );
          return { kind: 'throttled' };
        case 'reuse':
          logger.warn(
            {
              event: 'security.refresh_token_reuse',
              familyId: txResult.familyId,
              revokedCount: txResult.revokedCount,
              ...logContext,
            },
            'refresh token reuse detected; token family revoked',
          );
          return { kind: 'reuse_detected' };
        case 'rotated': {
          if (txResult.grace) {
            logger.info(
              { event: 'auth.refresh_grace_used', familyId: txResult.familyId, ...logContext },
              'just-rotated refresh token accepted within the grace window',
            );
          }
          // Role/tenant are re-read from the DB on every rotation (never trusted from the old JWT).
          const ctx = await resolveMembership(userId);
          if (ctx === null) {
            await revokeFamilyLocked(userId, txResult.familyId);
            return { kind: 'invalid' };
          }
          const accessToken = await signAccessToken(ctx, accessSecret, txResult.rotatedAt);
          return { kind: 'rotated', session: { accessToken, refreshToken: txResult.nextToken } };
        }
      }
    },

    /** Revokes the presented token's whole family. Idempotent. */
    async logout(rawToken: string | undefined): Promise<void> {
      if (rawToken === undefined) return;
      const row = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashRefreshToken(rawToken) },
        select: { userId: true, familyId: true },
      });
      if (row !== null) await revokeFamilyLocked(row.userId, row.familyId);
    },

    me: loadMe,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
