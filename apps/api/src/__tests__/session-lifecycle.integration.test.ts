import { prisma } from '@stratosfera/db';
import { ErrorResponseSchema } from '@stratosfera/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { REFRESH_GRACE_MAX_ROTATIONS, REFRESH_GRACE_SECONDS } from '../modules/auth/auth.service';
import { generateOpaqueToken, hashRefreshToken, sha256Hex } from '../modules/auth/tokens';
import {
  AUTH_COOKIE,
  TEST_PASSWORD,
  TestFixtures,
  buildTestApp,
  getSetCookie,
} from './helpers/test-app';

const NEW_PASSWORD = 'Brand-New-Pass-42';
let clock = new Date();
const app = buildTestApp({ now: () => clock });
const fixtures = new TestFixtures();

beforeEach(() => {
  clock = new Date();
});

afterAll(async () => {
  await fixtures.cleanup();
});

function advance(seconds: number): void {
  clock = new Date(clock.getTime() + seconds * 1000);
}

async function signUp(label: string) {
  const { res, me, email } = await fixtures.registerOwner(app, label);
  return { token: refreshCookie(res), userId: me.user.id, email };
}

function refreshCookie(res: request.Response): string {
  const token = getSetCookie(res, AUTH_COOKIE.REFRESH);
  if (token === undefined || token === '') throw new Error('missing refresh cookie');
  return token;
}

const withToken = async (route: 'refresh' | 'logout', token: string) =>
  request(app).post(`/api/v1/auth/${route}`).set('Cookie', `${AUTH_COOKIE.REFRESH}=${token}`);

async function rotate(token: string): Promise<string> {
  const res = await withToken('refresh', token);
  expect(res.status).toBe(204);
  return refreshCookie(res);
}

const liveTokens = (userId: string) =>
  prisma.refreshToken.count({ where: { userId, revokedAt: null } });

describe('refresh grace window', () => {
  it('rotates the live token when a just-rotated one is replayed', async () => {
    const { token, userId } = await signUp('grace');
    const second = await rotate(token);
    const third = await rotate(token);
    expect(await liveTokens(userId)).toBe(1);
    const live = await prisma.refreshToken.findFirstOrThrow({
      where: { userId, revokedAt: null },
    });
    expect(live.tokenHash).toBe(hashRefreshToken(third));
    // The tab that lost the race still holds `second` and recovers the same way.
    await rotate(second);
    expect(await liveTokens(userId)).toBe(1);
  });

  it('ends with the window: a later replay revokes the family', async () => {
    const { token, userId } = await signUp('grace-end');
    const second = await rotate(token);
    advance(REFRESH_GRACE_SECONDS + 1);
    const replay = await withToken('refresh', token);
    expect(replay.status).toBe(401);
    expect(ErrorResponseSchema.parse(replay.body).error.code).toBe('AUTH_TOKEN_REUSE_DETECTED');
    expect(await liveTokens(userId)).toBe(0);
    expect((await withToken('refresh', second)).status).toBe(401);
  });

  it('still exposes a thief who used the window', async () => {
    const { token, userId } = await signUp('grace-thief');
    const victimToken = await rotate(token);
    await rotate(token); // the thief
    advance(REFRESH_GRACE_SECONDS + 1);
    const res = await withToken('refresh', victimToken);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('AUTH_TOKEN_REUSE_DETECTED');
    expect(await liveTokens(userId)).toBe(0);
  });

  it('caps the extra rotations per family, also in parallel, and keeps the session', async () => {
    const { token, userId } = await signUp('grace-cap');
    const attempts = REFRESH_GRACE_MAX_ROTATIONS + 4;
    const results = await Promise.all(
      Array.from({ length: attempts }, () => withToken('refresh', token)),
    );
    const rotated = results.filter((r) => r.status === 204);
    const throttled = results.filter((r) => r.status === 429);
    // One regular rotation plus the allowed extra ones.
    expect(rotated).toHaveLength(1 + REFRESH_GRACE_MAX_ROTATIONS);
    expect(throttled).toHaveLength(attempts - rotated.length);
    for (const res of throttled) {
      expect(ErrorResponseSchema.parse(res.body).error.code).toBe('RATE_LIMITED');
      expect(res.headers['retry-after']).toBe(String(REFRESH_GRACE_SECONDS));
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    expect(await prisma.refreshToken.count({ where: { userId } })).toBe(1 + rotated.length);
    const live = await prisma.refreshToken.findFirstOrThrow({
      where: { userId, revokedAt: null },
    });
    const holder = rotated.map(refreshCookie).find((t) => hashRefreshToken(t) === live.tokenHash);
    await rotate(holder ?? '');
  });

  it('gives no grace after logout', async () => {
    const { token, userId } = await signUp('grace-logout');
    const second = await rotate(token);
    expect((await withToken('logout', second)).status).toBe(204);
    expect((await withToken('refresh', token)).status).toBe(401);
    expect((await withToken('refresh', second)).status).toBe(401);
    expect(await liveTokens(userId)).toBe(0);
  });

  it('rejects an expired token', async () => {
    const { token } = await signUp('expired');
    advance(400 * 24 * 60 * 60);
    expect((await withToken('refresh', token)).status).toBe(401);
  });
});

const WaitersSchema = z.array(z.object({ count: z.number() })).length(1);

/** Sessions waiting for the user lock right now (other suites may wait on other locks). */
async function lockWaiters(): Promise<number> {
  const rows = await prisma.$queryRaw<unknown[]>`
    SELECT count(*)::int AS count FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'
      AND query LIKE '%FOR NO KEY UPDATE%' AND query LIKE '%FROM users%'`;
  return WaitersSchema.parse(rows)[0]?.count ?? 0;
}

/**
 * Starts the requests one by one while the user row is locked, so they are all
 * past their first reads and queue up in the given order; then releases the lock.
 */
async function raceInOrder(
  userId: string,
  requests: readonly (() => Promise<request.Response>)[],
): Promise<request.Response[]> {
  const pending = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const started: Promise<request.Response>[] = [];
      for (const start of requests) {
        started.push(start());
        await vi.waitFor(
          async () => {
            expect(await lockWaiters()).toBe(started.length);
          },
          { timeout: 5_000 },
        );
      }
      return { started };
    },
    { timeout: 15_000 },
  );
  return Promise.all(pending.started);
}

describe('sessions racing a password reset or logout', () => {
  async function resetRequest(userId: string) {
    const raw = generateOpaqueToken();
    await prisma.passwordResetToken.create({
      data: { userId, tokenHash: sha256Hex(raw), expiresAt: new Date(Date.now() + 60_000) },
    });
    return async () =>
      request(app).post('/api/v1/auth/reset-password').send({ token: raw, password: NEW_PASSWORD });
  }
  const loginWith = (email: string, password: string) => async () =>
    request(app).post('/api/v1/auth/login').send({ email, password });

  it('reset, then refresh: the refresh is rejected', async () => {
    const { token, userId } = await signUp('race-reset-refresh');
    const reset = await resetRequest(userId);
    const results = await raceInOrder(userId, [reset, () => withToken('refresh', token)]);
    expect(results.map((r) => r.status)).toEqual([200, 401]);
    expect(await liveTokens(userId)).toBe(0);
  });

  it('refresh, then reset: the token issued in between is revoked', async () => {
    const { token, userId } = await signUp('race-refresh-reset');
    const reset = await resetRequest(userId);
    const results = await raceInOrder(userId, [() => withToken('refresh', token), reset]);
    expect(results.map((r) => r.status)).toEqual([204, 200]);
    expect(await liveTokens(userId)).toBe(0);
  });

  it('reset, then login with the old password: no session is issued', async () => {
    const { email, userId } = await signUp('race-reset-login');
    const reset = await resetRequest(userId);
    const results = await raceInOrder(userId, [reset, loginWith(email, TEST_PASSWORD)]);
    expect(results.map((r) => r.status)).toEqual([200, 401]);
    expect(await liveTokens(userId)).toBe(0);
    expect((await loginWith(email, NEW_PASSWORD)()).status).toBe(200);
  });

  it('login with the old password, then reset: the new session is revoked', async () => {
    const { email, userId } = await signUp('race-login-reset');
    const reset = await resetRequest(userId);
    const results = await raceInOrder(userId, [loginWith(email, TEST_PASSWORD), reset]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await liveTokens(userId)).toBe(0);
  });

  it('logout and refresh: no session survives in either order', async () => {
    for (const order of ['logout-first', 'refresh-first'] as const) {
      const { token, userId } = await signUp(`race-${order}`);
      const requests = [() => withToken('logout', token), () => withToken('refresh', token)];
      const results = await raceInOrder(
        userId,
        order === 'logout-first' ? requests : requests.reverse(),
      );
      expect(results.map((r) => r.status)).toEqual(
        order === 'logout-first' ? [204, 401] : [204, 204],
      );
      expect(await liveTokens(userId)).toBe(0);
    }
  });
});
