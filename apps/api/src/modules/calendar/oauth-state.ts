import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import { z } from 'zod';

/**
 * OAuth `state` = `<nonce>.<HMAC-SHA256(nonce)>` (both base64url). The
 * signature proves we minted it; the Redis record (`SET NX EX`, consumed with
 * `GETDEL`) binds it to a tenant + user and makes it strictly single-use.
 */

export const OAUTH_STATE_TTL_SECONDS = 600;
const NONCE_BYTES = 24;
const NONCE_RE = /^[A-Za-z0-9_-]{32}$/;
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;

export function deriveOAuthStateKey(secret: Uint8Array): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'stratosfera-oauth-state-v1', 32));
}

export interface OAuthStateSigner {
  /** Mints a fresh random nonce and its signed state string. */
  create(): { nonce: string; state: string };
  /** Returns the nonce when the signature is valid, otherwise null. */
  verify(state: string): string | null;
}

export function createOAuthStateSigner(key: Buffer): OAuthStateSigner {
  const sign = (nonce: string) => createHmac('sha256', key).update(nonce).digest('base64url');
  return {
    create() {
      const nonce = randomBytes(NONCE_BYTES).toString('base64url');
      return { nonce, state: `${nonce}.${sign(nonce)}` };
    },
    verify(state) {
      const [nonce, sig, ...rest] = state.split('.');
      if (nonce === undefined || sig === undefined || rest.length > 0) return null;
      if (!NONCE_RE.test(nonce) || !SIG_RE.test(sig)) return null;
      const expected = Buffer.from(sign(nonce), 'utf8');
      const actual = Buffer.from(sig, 'utf8');
      return expected.length === actual.length && timingSafeEqual(expected, actual) ? nonce : null;
    },
  };
}

export const OAuthStatePayloadSchema = z.object({
  tenantId: z.uuid(),
  userId: z.uuid(),
  /**
   * SHA-256 of the cookie of the browser that started the flow. Absent only in
   * states saved by an older release, which the callback rejects.
   */
  browserHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type OAuthStatePayload = z.infer<typeof OAuthStatePayloadSchema>;

export interface OAuthStateStore {
  /** Stores the payload once (`NX`); false when the nonce already exists. */
  save(nonce: string, payload: OAuthStatePayload, ttlSeconds: number): Promise<boolean>;
  /** Atomically reads and deletes; null when missing, expired or already used. */
  consume(nonce: string): Promise<OAuthStatePayload | null>;
}

export function oauthStateRedisKey(nonce: string): string {
  return `oauth:google:${nonce}`;
}

export function createRedisOAuthStateStore(redis: Redis): OAuthStateStore {
  return {
    async save(nonce, payload, ttlSeconds) {
      const result = await redis.set(
        oauthStateRedisKey(nonce),
        JSON.stringify(payload),
        'EX',
        ttlSeconds,
        'NX',
      );
      return result === 'OK';
    },
    async consume(nonce) {
      const raw = await redis.getdel(oauthStateRedisKey(nonce));
      if (raw === null) return null;
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch (err: unknown) {
        throw new Error('Corrupt OAuth state record', { cause: err });
      }
      return OAuthStatePayloadSchema.parse(json);
    },
  };
}
