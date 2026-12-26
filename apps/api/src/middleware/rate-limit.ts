import { AppError } from '@stratosfera/shared';
import { rateLimitIpKey } from '@stratosfera/shared/server';
import type { Request, RequestHandler, Response } from 'express';
import type { RateLimitRule, RateLimiter } from '../lib/rate-limiter';
import { getAuth } from '../modules/auth/auth-context';

export interface RateLimitOptions {
  limiter: RateLimiter;
  /** Logical bucket name, e.g. `login-ip` or `sandbox-msg`. */
  name: string;
  rule: RateLimitRule;
  key: (req: Request) => string;
}

/**
 * Counts one hit; over the limit → `Retry-After` + 429, so later buckets are never
 * touched. Use `reportCount: false` for a bucket shared by several callers: its
 * count would tell one of them what the others did.
 */
export async function enforceRateLimit(
  res: Response,
  limiter: RateLimiter,
  key: string,
  rule: RateLimitRule,
  { reportCount = true }: { reportCount?: boolean } = {},
): Promise<void> {
  const result = await limiter.hit(key, rule.limit, rule.windowSec);
  if (reportCount) {
    res.setHeader('RateLimit-Limit', String(rule.limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, rule.limit - result.count)));
  }
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    throw new AppError('RATE_LIMITED', 'Too many requests, please try again later');
  }
}

export function rateLimit({ limiter, name, rule, key }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    await enforceRateLimit(res, limiter, `${name}:${key(req)}`, rule);
    next();
  };
}

export type TenantBucket = readonly [name: string, rule: RateLimitRule];

/** Counts one hit in each per-tenant bucket, in order (behind `requireAuth`). */
export async function enforceTenantLimits(
  req: Request,
  res: Response,
  limiter: RateLimiter,
  buckets: readonly TenantBucket[],
): Promise<void> {
  const { tenantId } = getAuth(req);
  for (const [name, rule] of buckets) {
    await enforceRateLimit(res, limiter, `${name}:${tenantId}`, rule);
  }
}

export function tenantRateLimit(
  limiter: RateLimiter,
  buckets: readonly TenantBucket[],
): RequestHandler {
  return async (req, res, next) => {
    await enforceTenantLimits(req, res, limiter, buckets);
    next();
  };
}

/** Rate-limit key of the caller (requires `clientIpMiddleware`; IPv6 is grouped by /64). */
export function clientIpKey(req: Request): string {
  return rateLimitIpKey(req.clientIp ?? '');
}
