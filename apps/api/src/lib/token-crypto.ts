import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM encryption for OAuth tokens / API secrets at rest
 * (`channel_connections.encrypted_credentials`).
 *
 * Format: `v1:<iv12 base64url>:<authTag16 base64url>:<ciphertext base64url>`.
 * The key is derived with HKDF-SHA256 from a master secret, so the raw env
 * value is never used directly as a cipher key.
 */

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const TOKEN_KEY_INFO = 'stratosfera-oauth-token-v1';
/** Distinct HKDF domain label for the non-production fallback derivation. */
const DEV_FALLBACK_INFO = 'stratosfera-oauth-token-dev-fallback-v1';

export const OAUTH_TOKEN_KEY_MIN_LENGTH = 32;

/** Decryption failed: malformed payload, tampered ciphertext / tag, or wrong key. */
export class TokenDecryptionError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'TokenDecryptionError';
  }
}

export interface TokenCipher {
  encrypt(plaintext: string): string;
  decrypt(payload: string): string;
}

export function deriveTokenKey(masterSecret: Uint8Array | string): Buffer {
  return Buffer.from(hkdfSync('sha256', masterSecret, Buffer.alloc(0), TOKEN_KEY_INFO, KEY_BYTES));
}

export function createTokenCipher(masterSecret: Uint8Array | string): TokenCipher {
  const key = deriveTokenKey(masterSecret);
  return {
    encrypt(plaintext) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [
        VERSION,
        iv.toString('base64url'),
        tag.toString('base64url'),
        ciphertext.toString('base64url'),
      ].join(':');
    },
    decrypt(payload) {
      const parts = payload.split(':');
      if (parts.length !== 4 || parts[0] !== VERSION) {
        throw new TokenDecryptionError('Unsupported encrypted token format');
      }
      const [, ivPart = '', tagPart = '', dataPart = ''] = parts;
      const iv = Buffer.from(ivPart, 'base64url');
      const tag = Buffer.from(tagPart, 'base64url');
      const data = Buffer.from(dataPart, 'base64url');
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
        throw new TokenDecryptionError('Malformed encrypted token');
      }
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      } catch (err: unknown) {
        // GCM tag verification failure: tampered data or wrong key.
        throw new TokenDecryptionError('Encrypted token failed authentication', { cause: err });
      }
    },
  };
}

export interface TokenSecretEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  OAUTH_TOKEN_ENCRYPTION_KEY?: string | undefined;
  JWT_ACCESS_SECRET: string;
}

/**
 * Production requires an explicit `OAUTH_TOKEN_ENCRYPTION_KEY` (enforced by
 * the env schema). Dev / test fall back to a key derived from
 * `JWT_ACCESS_SECRET` under a distinct HKDF label, so the two keys differ.
 */
export function resolveTokenMasterSecret(env: TokenSecretEnv): Buffer {
  if (env.OAUTH_TOKEN_ENCRYPTION_KEY !== undefined) {
    return Buffer.from(env.OAUTH_TOKEN_ENCRYPTION_KEY, 'utf8');
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('OAUTH_TOKEN_ENCRYPTION_KEY is required in production');
  }
  return Buffer.from(
    hkdfSync('sha256', env.JWT_ACCESS_SECRET, Buffer.alloc(0), DEV_FALLBACK_INFO, KEY_BYTES),
  );
}
