import { AppError } from '@stratosfera/shared';
import type { Request, RequestHandler } from 'express';
import type { RateLimitRule, RateLimiter } from '../lib/rate-limiter';

export interface RateLimitOptions {
  limiter: RateLimiter;
  /** Logical bucket name, e.g. `auth` or `sandbox-msg`. */
  name: string;
  rule: RateLimitRule;
  key: (req: Request) => string;
}

export function rateLimit({ limiter, name, rule, key }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    const result = await limiter.hit(`${name}:${key(req)}`, rule.limit, rule.windowSec);
    res.setHeader('RateLimit-Limit', String(rule.limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, rule.limit - result.count)));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      throw new AppError('RATE_LIMITED', 'Too many requests, please try again later');
    }
    next();
  };
}

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}
