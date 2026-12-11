import {
  AUTH_COOKIE,
  AppError,
  LoginRequestSchema,
  RegisterRequestSchema,
} from '@stratosfera/shared';
import { type Request, Router } from 'express';
import { readCookie } from '../../lib/cookies';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireAuth } from '../../middleware/auth';
import { clientIp, rateLimit } from '../../middleware/rate-limit';
import { getAuth } from './auth-context';
import type { AuthService, RequestMeta } from './auth.service';
import { clearSessionCookies, setSessionCookies } from './cookies';

export interface AuthRouterDeps {
  authService: AuthService;
  accessSecret: Uint8Array;
  secureCookies: boolean;
  now: () => Date;
  rateLimiter: RateLimiter;
  authRateLimit: RateLimitRule;
}

function requestMeta(req: Request): RequestMeta {
  return {
    correlationId: req.correlationId,
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
  };
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const { authService, secureCookies } = deps;
  const router = Router();
  const authLimiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'auth',
    rule: deps.authRateLimit,
    key: clientIp,
  });

  router.post('/register', authLimiter, async (req, res) => {
    const input = RegisterRequestSchema.parse(req.body);
    const { session, me } = await authService.register(input, requestMeta(req));
    setSessionCookies(res, session, secureCookies);
    res.status(201).json(me);
  });

  router.post('/login', authLimiter, async (req, res) => {
    const input = LoginRequestSchema.parse(req.body);
    const { session, me } = await authService.login(input, requestMeta(req));
    setSessionCookies(res, session, secureCookies);
    res.status(200).json(me);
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
