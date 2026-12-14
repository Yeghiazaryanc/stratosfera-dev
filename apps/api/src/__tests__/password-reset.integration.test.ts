import { prisma } from '@stratosfera/db';
import {
  ErrorResponseSchema,
  PASSWORD_RESET_TOKEN_TTL_SECONDS,
  PasswordResetResponseSchema,
  UI_LOCALE_COOKIE,
} from '@stratosfera/shared';
import { hashPassword } from '@stratosfera/shared/server';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import { FORGOT_PASSWORD_RESPONSE } from '../modules/auth/auth.routes';
import { processPasswordResetJob } from '../modules/auth/password-reset-worker';
import { createPasswordResetService } from '../modules/auth/password-reset.service';
import { generateOpaqueToken, sha256Hex } from '../modules/auth/tokens';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  AUTH_COOKIE,
  TEST_PASSWORD,
  TestFixtures,
  buildTestApp,
  createMemoryRateLimiter,
  createRecordingPasswordResetQueue,
  getSetCookie,
  getSetCookieHeader,
} from './helpers/test-app';

const WEB_ORIGIN = 'http://localhost:3000';
const NEW_PASSWORD = 'Brand-New-Pass-42';

const emailProvider = new MockEmailProvider();
const service = createPasswordResetService({
  emailProvider,
  webOrigin: WEB_ORIGIN,
  logger: createLogger({ level: 'silent' }),
  now: () => new Date(),
});
// Runs the worker job inline so the whole flow is observable end to end.
const queue = createRecordingPasswordResetQueue((payload) => service.requestReset(payload));
const app = buildTestApp({ emailProvider, passwordResetQueue: queue });
const fixtures = new TestFixtures();

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(() => {
  emailProvider.deliveries.length = 0;
  queue.payloads.length = 0;
});

function forgot(target: Express, email: string, ip = '203.0.113.10') {
  return request(target)
    .post('/api/v1/auth/forgot-password')
    .set('X-Forwarded-For', ip)
    .send({ email });
}

function reset(token: string, password = NEW_PASSWORD) {
  return request(app).post('/api/v1/auth/reset-password').send({ token, password });
}

/** Extracts the raw token from the last captured reset email. */
function lastEmailedToken(): string {
  const delivery = emailProvider.deliveries.at(-1);
  if (delivery === undefined) throw new Error('no reset email captured');
  const match = /\/reset-password\?token=([A-Za-z0-9_-]+)/.exec(delivery.text);
  if (match?.[1] === undefined) throw new Error('reset link missing from email');
  return match[1];
}

async function requestTokenFor(email: string): Promise<string> {
  const res = await forgot(app, email);
  expect(res.status).toBe(200);
  return lastEmailedToken();
}

describe('POST /auth/forgot-password', () => {
  it('returns the same 200 body for existing and unknown emails', async () => {
    const { email } = await fixtures.registerOwner(app, 'fp-exists');
    const known = await forgot(app, email);
    const unknown = await forgot(app, fixtures.uniqueEmail('fp-unknown'));

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.text).toBe(unknown.text);
    expect(PasswordResetResponseSchema.parse(known.body)).toEqual(FORGOT_PASSWORD_RESPONSE);

    // Both requests enqueue a job; only the real account gets a user id and an email.
    expect(queue.payloads).toHaveLength(2);
    expect(queue.payloads[0]?.userId).not.toBeNull();
    expect(queue.payloads[1]?.userId).toBeNull();
    expect(emailProvider.deliveries).toHaveLength(1);
    expect(emailProvider.deliveries[0]?.to).toBe(email);
    expect(emailProvider.deliveries[0]?.text).toContain(`${WEB_ORIGIN}/reset-password?token=`);
  });

  it('normalizes the email and stores only the SHA-256 hash of the token', async () => {
    const { email, me } = await fixtures.registerOwner(app, 'fp-hash');
    const res = await forgot(app, `  ${email.toUpperCase()} `);
    expect(res.status).toBe(200);
    const raw = lastEmailedToken();
    expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const rows = await prisma.passwordResetToken.findMany({ where: { userId: me.user.id } });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.tokenHash).toBe(sha256Hex(raw));
    expect(JSON.stringify(rows)).not.toContain(raw);
    expect(row?.usedAt).toBeNull();
    const ttlMs = (row?.expiresAt.getTime() ?? 0) - (row?.createdAt.getTime() ?? 0);
    expect(Math.abs(ttlMs - PASSWORD_RESET_TOKEN_TTL_SECONDS * 1000)).toBeLessThan(5_000);
  });

  it('invalidates the previous unused token when a new one is issued', async () => {
    const { email } = await fixtures.registerOwner(app, 'fp-rotate');
    const first = await requestTokenFor(email);
    const second = await requestTokenFor(email);
    expect(second).not.toBe(first);

    const stale = await reset(first);
    expect(stale.status).toBe(400);
    expect(ErrorResponseSchema.parse(stale.body).error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    expect((await reset(second)).status).toBe(200);
  });

  it('localizes the email from the UI locale cookie', async () => {
    const { email } = await fixtures.registerOwner(app, 'fp-locale');
    const res = await request(app)
      .post('/api/v1/auth/forgot-password')
      .set('Cookie', `${UI_LOCALE_COOKIE}=hy`)
      .send({ email });
    expect(res.status).toBe(200);
    expect(queue.payloads[0]?.locale).toBe('hy');
    expect(emailProvider.deliveries[0]?.subject).toContain('գաղտնաբառի');
  });

  it('rejects an invalid email with 400 VALIDATION_ERROR', async () => {
    const res = await forgot(app, 'not-an-email');
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
    expect(queue.payloads).toHaveLength(0);
  });

  it('rate-limits per normalized email, across rotating IPs', async () => {
    const limited = buildTestApp({
      rateLimiter: createMemoryRateLimiter(),
      rateLimits: {
        forgotPasswordIp: { limit: 100, windowSec: 900 },
        forgotPasswordEmail: { limit: 2, windowSec: 3600 },
      },
    });
    const email = fixtures.uniqueEmail('fp-email-limit');
    expect((await forgot(limited, email, '198.51.100.1')).status).toBe(200);
    expect((await forgot(limited, email.toUpperCase(), '198.51.100.2')).status).toBe(200);
    const blocked = await forgot(limited, email, '198.51.100.3');
    expect(blocked.status).toBe(429);
    expect(ErrorResponseSchema.parse(blocked.body).error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    // Another email is unaffected.
    expect((await forgot(limited, fixtures.uniqueEmail('fp-other'), '198.51.100.4')).status).toBe(
      200,
    );
  });

  it('rate-limits per client IP', async () => {
    const limited = buildTestApp({
      rateLimiter: createMemoryRateLimiter(),
      rateLimits: {
        forgotPasswordIp: { limit: 2, windowSec: 900 },
        forgotPasswordEmail: { limit: 100, windowSec: 3600 },
      },
    });
    const ip = '198.51.100.50';
    expect((await forgot(limited, fixtures.uniqueEmail('ip-a'), ip)).status).toBe(200);
    expect((await forgot(limited, fixtures.uniqueEmail('ip-b'), ip)).status).toBe(200);
    expect((await forgot(limited, fixtures.uniqueEmail('ip-c'), ip)).status).toBe(429);
  });
});

describe('POST /auth/reset-password', () => {
  it('updates the password, clears cookies and revokes every refresh token', async () => {
    const { email, me, res: registered } = await fixtures.registerOwner(app, 'rp-ok');
    const oldRefresh = getSetCookie(registered, AUTH_COOKIE.REFRESH);
    expect(oldRefresh).toBeDefined();
    // A second live session on another device.
    const second = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: TEST_PASSWORD });
    expect(second.status).toBe(200);

    const token = await requestTokenFor(email);
    const res = await reset(token);
    expect(res.status).toBe(200);
    PasswordResetResponseSchema.parse(res.body);
    expect(getSetCookieHeader(res, AUTH_COOKIE.ACCESS)).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(getSetCookieHeader(res, AUTH_COOKIE.REFRESH)).toMatch(/Expires=Thu, 01 Jan 1970/);

    const active = await prisma.refreshToken.count({
      where: { userId: me.user.id, revokedAt: null },
    });
    expect(active).toBe(0);
    const refresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${AUTH_COOKIE.REFRESH}=${oldRefresh ?? ''}`);
    expect(refresh.status).toBe(401);

    const oldLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: TEST_PASSWORD });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: NEW_PASSWORD });
    expect(newLogin.status).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: me.user.id } });
    expect(user.passwordHash).toMatch(/^scrypt\$/);
  });

  it('rejects an already-used token', async () => {
    const { email } = await fixtures.registerOwner(app, 'rp-used');
    const token = await requestTokenFor(email);
    expect((await reset(token)).status).toBe(200);
    const replay = await reset(token, 'Another-Pass-99');
    expect(replay.status).toBe(400);
    expect(ErrorResponseSchema.parse(replay.body).error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
  });

  it('lets exactly one of two concurrent replays win', async () => {
    const { email } = await fixtures.registerOwner(app, 'rp-race');
    const token = await requestTokenFor(email);
    const results = await Promise.all([
      reset(token, 'Racer-One-111'),
      reset(token, 'Racer-Two-222'),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 400]);
  });

  it('rejects an expired token', async () => {
    const { me } = await fixtures.registerOwner(app, 'rp-expired');
    const raw = generateOpaqueToken();
    await prisma.passwordResetToken.create({
      data: {
        userId: me.user.id,
        tokenHash: sha256Hex(raw),
        expiresAt: new Date(Date.now() - 1_000),
      },
    });
    const res = await reset(raw);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
  });

  it('rejects an unknown token without leaking internals', async () => {
    const res = await reset(generateOpaqueToken());
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    expect(res.text).not.toMatch(/prisma|password_reset_tokens|stack/i);
  });

  it('rejects a weak password with 400 VALIDATION_ERROR and keeps the token usable', async () => {
    const { email } = await fixtures.registerOwner(app, 'rp-weak');
    const token = await requestTokenFor(email);
    const weak = await reset(token, 'short');
    expect(weak.status).toBe(400);
    expect(ErrorResponseSchema.parse(weak.body).error.fieldErrors?.password).toBeDefined();
    expect((await reset(token)).status).toBe(200);
  });
});

describe('password reset worker job', () => {
  it('does nothing for a null user', async () => {
    const outcome = await processPasswordResetJob(
      { userId: null, locale: null, correlationId: 'c-null' },
      { service, logger: createLogger({ level: 'silent' }), jobId: 'j1' },
    );
    expect(outcome).toEqual({ status: 'skipped', reason: 'no_active_user' });
    expect(emailProvider.deliveries).toHaveLength(0);
  });

  it('skips inactive users', async () => {
    const email = fixtures.uniqueEmail('rp-inactive');
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(TEST_PASSWORD),
        fullName: 'Inactive',
        isActive: false,
      },
    });
    const res = await forgot(app, email);
    expect(res.status).toBe(200);
    expect(queue.payloads[0]?.userId).toBeNull();
    const outcome = await service.requestReset({
      userId: user.id,
      locale: null,
      correlationId: 'c-inactive',
    });
    expect(outcome.status).toBe('skipped');
    expect(emailProvider.deliveries).toHaveLength(0);
  });

  it('rejects malformed payloads as unrecoverable', async () => {
    await expect(
      processPasswordResetJob(
        { userId: 'nope' },
        { service, logger: createLogger({ level: 'silent' }), jobId: 'j2' },
      ),
    ).rejects.toThrow('Invalid job payload');
  });
});
