import { prisma } from '@stratosfera/db';
import {
  AUTH_COOKIE,
  AppError,
  ForgotPasswordInputSchema,
  type LanguageCode,
  LanguageCodeSchema,
  LoginRequestSchema,
  type PasswordResetResponse,
  RegisterRequestSchema,
  ResetPasswordInputSchema,
  UI_LOCALE_COOKIE,
} from '@stratosfera/shared';
import { type Request, type RequestHandler, Router } from 'express';
import { readCookie } from '../../lib/cookies';
import type { RateLimitConfig, RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireAuth } from '../../middleware/auth';
import { clientIpKey, enforceRateLimit, rateLimit } from '../../middleware/rate-limit';
import { getAuth } from './auth-context';
import { type AuthService, REFRESH_GRACE_SECONDS, type RequestMeta } from './auth.service';
import { clearSessionCookies, setSessionCookies } from './cookies';
import type { PasswordResetQueue } from './password-reset-queue';
import type { PasswordResetService } from './password-reset.service';
import { sha256Hex } from './tokens';

/** Identical for every accepted request: never reveals whether the account exists. */
export const FORGOT_PASSWORD_RESPONSE: PasswordResetResponse = {
  message: 'If an account exists for this email, we have sent a password reset link.',
};
export const RESET_PASSWORD_RESPONSE: PasswordResetResponse = {
  message: 'Your password has been reset. Please sign in with your new password.',
};

export interface PasswordResetRouteDeps {
  service: PasswordResetService;
  queue: PasswordResetQueue;
}

type AuthRateLimits = Pick<
  RateLimitConfig,
  | 'loginIp'
  | 'loginIpEmail'
  | 'register'
  | 'forgotPasswordIp'
  | 'forgotPasswordIpEmail'
  | 'forgotPasswordEmail'
  | 'resetPassword'
>;

export interface AuthRouterDeps {
  authService: AuthService;
  accessSecret: Uint8Array;
  secureCookies: boolean;
  now: () => Date;
  /** Sets `req.clientIp` (address signed by the web tier, else the direct peer). */
  clientIp: RequestHandler;
  rateLimiter: RateLimiter;
  rateLimits: AuthRateLimits;
  passwordReset: PasswordResetRouteDeps;
}

/** UI locale cookie → email locale (`null` when absent or not an email language). */
function requestLocale(req: Request): LanguageCode | null {
  const parsed = LanguageCodeSchema.safeParse(
    readCookie(req, UI_LOCALE_COOKIE)?.trim().toLowerCase(),
  );
  return parsed.success ? parsed.data : null;
}

function requestMeta(req: Request): RequestMeta {
  return {
    correlationId: req.correlationId,
    ipAddress: req.clientIp ?? null,
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
  };
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const { authService, secureCookies, rateLimiter, rateLimits } = deps;
  const router = Router();
  router.use(deps.clientIp);

  const ipLimiter = (name: string, rule: RateLimitRule) =>
    rateLimit({ limiter: rateLimiter, name, rule, key: clientIpKey });

  router.post('/register', ipLimiter('register-ip', rateLimits.register), async (req, res) => {
    const input = RegisterRequestSchema.parse(req.body);
    const { session, me } = await authService.register(input, requestMeta(req));
    setSessionCookies(res, session, secureCookies);
    res.status(201).json(me);
  });

  // Order matters: a rejected IP never creates per-email keys (bounds Redis memory).
  router.post('/login', ipLimiter('login-ip', rateLimits.loginIp), async (req, res) => {
    // The schema trims and lowercases the email, so every spelling shares one bucket.
    const input = LoginRequestSchema.parse(req.body);
    await enforceRateLimit(
      res,
      rateLimiter,
      `login-ip-email:${clientIpKey(req)}:${sha256Hex(input.email)}`,
      rateLimits.loginIpEmail,
    );
    const { session, me } = await authService.login(input, requestMeta(req));
    setSessionCookies(res, session, secureCookies);
    res.status(200).json(me);
  });

  const { passwordReset } = deps;
  const forgotIpLimiter = ipLimiter('forgot-ip', rateLimits.forgotPasswordIp);
  const resetLimiter = ipLimiter('reset-ip', rateLimits.resetPassword);

  /**
   * Anti-enumeration: every accepted request does the same work (one indexed
   * lookup + one enqueue) and gets the same 200 body. Token issuance and the
   * email itself happen in the worker, off the request path.
   */
  router.post('/forgot-password', forgotIpLimiter, async (req, res) => {
    const input = ForgotPasswordInputSchema.parse(req.body);
    // Keyed by the digest so no plaintext email ever lands in Redis. The bucket
    // shared by all IPs comes last: one caller cannot use it up for the owner.
    const emailKey = sha256Hex(input.email);
    await enforceRateLimit(
      res,
      rateLimiter,
      `forgot-ip-email:${clientIpKey(req)}:${emailKey}`,
      rateLimits.forgotPasswordIpEmail,
    );
    await enforceRateLimit(
      res,
      rateLimiter,
      `forgot-email:${emailKey}`,
      rateLimits.forgotPasswordEmail,
      { reportCount: false },
    );
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, isActive: true },
    });
    await passwordReset.queue.enqueue({
      userId: user?.isActive === true ? user.id : null,
      locale: requestLocale(req),
      correlationId: req.correlationId,
    });
    res.status(200).json(FORGOT_PASSWORD_RESPONSE);
  });

  router.post('/reset-password', resetLimiter, async (req, res) => {
    const input = ResetPasswordInputSchema.parse(req.body);
    await passwordReset.service.resetPassword(input, requestMeta(req));
    // Every session was revoked server-side; drop this browser's cookies too.
    clearSessionCookies(res, secureCookies);
    res.status(200).json(RESET_PASSWORD_RESPONSE);
  });

  router.post('/refresh', async (req, res) => {
    const raw = readCookie(req, AUTH_COOKIE.REFRESH);
    if (raw === undefined) {
      clearSessionCookies(res, secureCookies);
      throw new AppError('UNAUTHENTICATED', 'Session expired, please sign in again');
    }
    const outcome = await authService.refresh(raw, requestMeta(req));
    switch (outcome.kind) {
      case 'rotated':
        setSessionCookies(res, outcome.session, secureCookies);
        res.status(204).end();
        return;
      case 'throttled':
        // The session stays valid, so the cookies are kept.
        res.setHeader('Retry-After', String(REFRESH_GRACE_SECONDS));
        throw new AppError('RATE_LIMITED', 'Too many requests, please try again later');
      case 'reuse_detected':
        clearSessionCookies(res, secureCookies);
        throw new AppError(
          'AUTH_TOKEN_REUSE_DETECTED',
          'Session was invalidated for security reasons, please sign in again',
        );
      case 'invalid':
        clearSessionCookies(res, secureCookies);
        throw new AppError('UNAUTHENTICATED', 'Session expired, please sign in again');
    }
  });

  router.post('/logout', async (req, res) => {
    await authService.logout(readCookie(req, AUTH_COOKIE.REFRESH));
    clearSessionCookies(res, secureCookies);
    res.status(204).end();
  });

  router.get(
    '/me',
    requireAuth({ accessSecret: deps.accessSecret, now: deps.now }),
    async (req, res) => {
      res.json(await authService.me(getAuth(req)));
    },
  );

  return router;
}
