import { AppError } from '@stratosfera/shared';
import type { Redis } from 'ioredis';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSec: number;
}

export interface RateLimiter {
  /** Records one hit for `key` in a fixed window of `windowSec` seconds. */
  hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult>;
}

export interface RateLimitRule {
  limit: number;
  windowSec: number;
}

export interface RateLimitConfig {
  /** POST /auth/login, per client IP (bounds password spraying and scrypt load). */
  loginIp: RateLimitRule;
  /**
   * POST /auth/login, per client IP + normalized email (SHA-256). There is no
   * per-email bucket: anyone could use it to lock a known address out.
   */
  loginIpEmail: RateLimitRule;
  /** POST /auth/register, per client IP. */
  register: RateLimitRule;
  /** POST /auth/forgot-password, per client IP. */
  forgotPasswordIp: RateLimitRule;
  /** POST /auth/forgot-password, per client IP + normalized email (SHA-256). */
  forgotPasswordIpEmail: RateLimitRule;
  /** POST /auth/forgot-password, per normalized email across all IPs (mail bombing). */
  forgotPasswordEmail: RateLimitRule;
  /** POST /auth/reset-password, per client IP. */
  resetPassword: RateLimitRule;
  /** POST /sandbox/conversations/:id/messages, per tenant. */
  sandboxMessages: RateLimitRule;
  /** Sandbox photos and voice notes, per tenant (on top of `sandboxMessages`). */
  sandboxMedia: RateLimitRule;
  /**
   * Sandbox AI turns per day, per tenant. Both rules use the same counter, so an
   * upgrade raises the cap at once. Kept in Redis: deleting a session must not reset it.
   */
  sandboxDayTrial: RateLimitRule;
  sandboxDayPaid: RateLimitRule;
  /** Knowledge sources created, uploaded, imported or re-indexed, per tenant. */
  knowledgeIndex: RateLimitRule;
  knowledgeIndexDay: RateLimitRule;
  /** Knowledge document saves and line toggles (each re-indexes), per tenant. */
  knowledgeEdit: RateLimitRule;
  knowledgeEditDay: RateLimitRule;
  /** POST /templates/:key/apply (embeds synchronously), per tenant. */
  templateApply: RateLimitRule;
  /** POST /billing/checkout (several Paddle calls), per tenant. */
  billingCheckout: RateLimitRule;
  /** POST /knowledge/search, per tenant. */
  knowledgeSearch: RateLimitRule;
  /** POST /knowledge/url (outbound fetches), per tenant. */
  knowledgeUrlImport: RateLimitRule;
  /** POST /services/import, per tenant. */
  servicesImport: RateLimitRule;
  /** POST /ai-config/webhook-test (synchronous outbound POST), per tenant. */
  webhookTest: RateLimitRule;
  /** POST /channels/meta/simulate (demo only), per tenant. */
  metaSimulate: RateLimitRule;
  /** POST /inbox/conversations/:id/messages (manual agent replies), per tenant. */
  inboxSend: RateLimitRule;
  /** POST /feedback (Feedback & Ideas emails), per user. */
  feedback: RateLimitRule;
  /** Meta inbound anti-spam: customer messages that may trigger an AI reply, per (tenant, channel, sender). */
  metaInboundSender: RateLimitRule;
}

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  loginIp: { limit: 50, windowSec: 15 * 60 },
  loginIpEmail: { limit: 10, windowSec: 15 * 60 },
  register: { limit: 20, windowSec: 15 * 60 },
  forgotPasswordIp: { limit: 20, windowSec: 15 * 60 },
  forgotPasswordIpEmail: { limit: 3, windowSec: 60 * 60 },
  forgotPasswordEmail: { limit: 10, windowSec: 60 * 60 },
  resetPassword: { limit: 30, windowSec: 15 * 60 },
  sandboxMessages: { limit: 30, windowSec: 5 * 60 },
  sandboxMedia: { limit: 10, windowSec: 10 * 60 },
  sandboxDayTrial: { limit: 100, windowSec: 24 * 60 * 60 },
  sandboxDayPaid: { limit: 500, windowSec: 24 * 60 * 60 },
  knowledgeIndex: { limit: 20, windowSec: 10 * 60 },
  knowledgeIndexDay: { limit: 100, windowSec: 24 * 60 * 60 },
  knowledgeEdit: { limit: 60, windowSec: 10 * 60 },
  knowledgeEditDay: { limit: 300, windowSec: 24 * 60 * 60 },
  templateApply: { limit: 10, windowSec: 10 * 60 },
  billingCheckout: { limit: 10, windowSec: 10 * 60 },
  knowledgeSearch: { limit: 60, windowSec: 5 * 60 },
  knowledgeUrlImport: { limit: 10, windowSec: 10 * 60 },
  servicesImport: { limit: 10, windowSec: 10 * 60 },
  webhookTest: { limit: 10, windowSec: 60 },
  metaSimulate: { limit: 30, windowSec: 60 },
  inboxSend: { limit: 120, windowSec: 60 },
  feedback: { limit: 5, windowSec: 60 * 60 },
  metaInboundSender: { limit: 20, windowSec: 10 * 60 },
};

/**
 * Fixed-window limiter on Redis. INCR + `EXPIRE ... NX` run atomically in one
 * MULTI, so every key always carries a TTL (never an orphaned counter).
 * Fails closed: if Redis is unavailable the request is rejected with 503.
 */
export function createRedisRateLimiter(redis: Redis, keyPrefix = 'rl'): RateLimiter {
  return {
    async hit(key, limit, windowSec) {
      const fullKey = `${keyPrefix}:${key}`;
      let results: [Error | null, unknown][] | null;
      try {
        results = await redis
          .multi()
          .incr(fullKey)
          .expire(fullKey, windowSec, 'NX')
          .ttl(fullKey)
          .exec();
      } catch (err: unknown) {
        throw new AppError('SERVICE_UNAVAILABLE', 'Service temporarily unavailable', {
          cause: err,
        });
      }
      if (results === null) {
        throw new AppError('SERVICE_UNAVAILABLE', 'Service temporarily unavailable');
      }
      const failed = results.find(([err]) => err !== null);
      if (failed?.[0]) {
        throw new AppError('SERVICE_UNAVAILABLE', 'Service temporarily unavailable', {
          cause: failed[0],
        });
      }
      const count = Number(results[0]?.[1]);
      const ttl = Number(results[2]?.[1]);
      return {
        allowed: count <= limit,
        count,
        retryAfterSec: ttl > 0 ? ttl : windowSec,
      };
    },
  };
}
