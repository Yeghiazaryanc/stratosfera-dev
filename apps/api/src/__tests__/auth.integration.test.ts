import { prisma } from '@stratosfera/db';
import { ErrorResponseSchema, MeResponseSchema } from '@stratosfera/shared';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { REFRESH_GRACE_SECONDS } from '../modules/auth/auth.service';
import { hashRefreshToken } from '../modules/auth/tokens';
import {
  AUTH_COOKIE,
  TEST_PASSWORD,
  TestFixtures,
  buildTestApp,
  createMemoryRateLimiter,
  getSetCookie,
  getSetCookieHeader,
} from './helpers/test-app';

const app = buildTestApp();
const fixtures = new TestFixtures();

afterAll(async () => {
  await fixtures.cleanup();
});

function refreshWith(token: string, target = app) {
  return request(target)
    .post('/api/v1/auth/refresh')
    .set('Cookie', `${AUTH_COOKIE.REFRESH}=${token}`);
}

describe('POST /auth/register → /auth/me', () => {
  it('sets HttpOnly cookies and /me returns the user, tenant and OWNER role', async () => {
    const { agent, res, email } = await fixtures.registerOwner(app, 'reg');

    const at = getSetCookieHeader(res, AUTH_COOKIE.ACCESS);
    const rt = getSetCookieHeader(res, AUTH_COOKIE.REFRESH);
    expect(at).toMatch(/HttpOnly/i);
    expect(at).toMatch(/SameSite=Lax/i);
    expect(at).toMatch(/Path=\//);
    expect(rt).toMatch(/HttpOnly/i);
    expect(rt).toMatch(/Path=\/api\/v1\/auth/);

    const me = await agent.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    const body = MeResponseSchema.parse(me.body);
    expect(body.user.email).toBe(email);
    expect(body.role).toBe('OWNER');
    expect(body.tenant).toMatchObject({ timezone: 'Asia/Yerevan', currency: 'AMD' });
    expect(body.tenant.slug).toMatch(/^test-reg-[a-z0-9]{6}$/);

    // Stored hashed (scrypt), never in plain text.
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash).toMatch(/^scrypt\$/);
  });

  it('normalizes email case and rejects a duplicate email with 409 CONFLICT', async () => {
    const { email } = await fixtures.registerOwner(app, 'dup');
    const res = await request(app).post('/api/v1/auth/register').send({
      workspaceName: 'Another',
      fullName: 'Dup',
      email: email.toUpperCase(),
      password: TEST_PASSWORD,
    });
    expect(res.status).toBe(409);
    const body = ErrorResponseSchema.parse(res.body);
    expect(body.error.code).toBe('CONFLICT');
    expect(body.error.fieldErrors?.email).toBeDefined();
    expect(res.text).not.toMatch(/P2002|prisma|unique constraint/i);
  });

  it('returns 401 from /me without a session', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('UNAUTHENTICATED');
  });
});

describe('POST /auth/refresh rotation & reuse detection', () => {
  it('rotates once, then reusing the old token revokes the whole family (401 AUTH_TOKEN_REUSE_DETECTED)', async () => {
    let clock = new Date();
    const timedApp = buildTestApp({ now: () => clock });
    const { res } = await fixtures.registerOwner(timedApp, 'rot');
    const original = getSetCookie(res, AUTH_COOKIE.REFRESH);
    expect(original).toBeDefined();
    if (original === undefined) return;

    const rotated = await refreshWith(original, timedApp);
    expect(rotated.status).toBe(204);
    const next = getSetCookie(rotated, AUTH_COOKIE.REFRESH);
    expect(next).toBeDefined();
    expect(next).not.toBe(original);
    expect(getSetCookie(rotated, AUTH_COOKIE.ACCESS)).toBeDefined();

    const oldRow = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(original) },
    });
    expect(oldRow.revokedAt).not.toBeNull();
    expect(oldRow.replacedByTokenId).not.toBeNull();

    // Attacker replays the stolen (already rotated) token after the grace window.
    clock = new Date(clock.getTime() + (REFRESH_GRACE_SECONDS + 1) * 1000);
    const replay = await refreshWith(original, timedApp);
    expect(replay.status).toBe(401);
    expect(ErrorResponseSchema.parse(replay.body).error.code).toBe('AUTH_TOKEN_REUSE_DETECTED');
    expect(getSetCookieHeader(replay, AUTH_COOKIE.ACCESS)).toMatch(/Expires=Thu, 01 Jan 1970/);

    const family = await prisma.refreshToken.findMany({ where: { familyId: oldRow.familyId } });
    expect(family).toHaveLength(2);
    expect(family.every((t) => t.revokedAt !== null)).toBe(true);

    // The legitimate holder's newer token is dead too.
    if (next === undefined) return;
    const legit = await refreshWith(next, timedApp);
    expect(legit.status).toBe(401);
  });

  it('keeps the session through parallel refreshes and leaves exactly one live token', async () => {
    const { res } = await fixtures.registerOwner(app, 'race');
    const token = getSetCookie(res, AUTH_COOKIE.REFRESH);
    if (token === undefined) throw new Error('missing refresh cookie');

    const results = await Promise.all([refreshWith(token), refreshWith(token), refreshWith(token)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([204, 204, 204]);
    const { familyId } = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(token) },
    });
    expect(await prisma.refreshToken.count({ where: { familyId, revokedAt: null } })).toBe(1);
  });

  it('rejects an unknown refresh token with 401 UNAUTHENTICATED', async () => {
    const res = await refreshWith('not-a-real-token');
    expect(res.status).toBe(401);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('UNAUTHENTICATED');
  });
});

describe('POST /auth/login', () => {
  it('returns an identical generic 401 for a wrong password and an unknown email', async () => {
    const { email } = await fixtures.registerOwner(app, 'login');

    const wrongPassword = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'Wrong-password-1' });
    const unknownEmail = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody-here@test.stratosfera.dev', password: 'Wrong-password-1' });

    for (const res of [wrongPassword, unknownEmail]) {
      expect(res.status).toBe(401);
      expect(getSetCookie(res, AUTH_COOKIE.ACCESS)).toBeUndefined();
    }
    const a = ErrorResponseSchema.parse(wrongPassword.body).error;
    const b = ErrorResponseSchema.parse(unknownEmail.body).error;
    expect(a.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect({ code: a.code, message: a.message }).toEqual({ code: b.code, message: b.message });
  });

  it('logs in with valid credentials (email case-insensitive)', async () => {
    const { email } = await fixtures.registerOwner(app, 'login-ok');
    const agent = request.agent(app);
    const res = await agent
      .post('/api/v1/auth/login')
      .send({ email: email.toUpperCase(), password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    expect(MeResponseSchema.parse(res.body).role).toBe('OWNER');
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
  });

  it('rate limits login attempts per IP (429 RATE_LIMITED)', async () => {
    const limited = buildTestApp({
      rateLimiter: createMemoryRateLimiter(),
      rateLimits: { loginIp: { limit: 2, windowSec: 900 } },
    });
    const attempt = () =>
      request(limited)
        .post('/api/v1/auth/login')
        .send({ email: 'x@test.stratosfera.dev', password: 'whatever1' });
    expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(401);
    const third = await attempt();
    expect(third.status).toBe(429);
    expect(third.headers['retry-after']).toBeDefined();
    expect(ErrorResponseSchema.parse(third.body).error.code).toBe('RATE_LIMITED');
  });
});

describe('POST /auth/logout', () => {
  it('revokes the refresh family and clears cookies', async () => {
    const { agent, res } = await fixtures.registerOwner(app, 'logout');
    const token = getSetCookie(res, AUTH_COOKIE.REFRESH);
    if (token === undefined) throw new Error('missing refresh cookie');

    const out = await agent.post('/api/v1/auth/logout');
    expect(out.status).toBe(204);
    const row = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hashRefreshToken(token) },
    });
    expect(row.revokedAt).not.toBeNull();
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
  });
});
