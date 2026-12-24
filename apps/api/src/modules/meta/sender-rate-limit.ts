import type { MetaChannelType } from '@stratosfera/shared';
import type { RateLimitResult, RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { sha256Hex } from '../auth/tokens';

/** Per-customer anti-spam budget for Meta inbound messages (limiter + window rule). */
export interface MetaSenderRateLimit {
  limiter: RateLimiter;
  rule: RateLimitRule;
}

/**
 * Limiter key for one customer of one tenant channel. The sender id (a WhatsApp
 * number is a phone number) only ever reaches Redis as its SHA-256 digest.
 */
export function metaSenderRateKey(
  tenantId: string,
  channel: MetaChannelType,
  senderId: string,
): string {
  return `meta-sender:${tenantId}:${channel}:${sha256Hex(senderId)}`;
}

/** Records one inbound customer message against the sender's fixed window. */
export function hitMetaSenderRate(
  budget: MetaSenderRateLimit,
  tenantId: string,
  channel: MetaChannelType,
  senderId: string,
): Promise<RateLimitResult> {
  return budget.limiter.hit(
    metaSenderRateKey(tenantId, channel, senderId),
    budget.rule.limit,
    budget.rule.windowSec,
  );
}
