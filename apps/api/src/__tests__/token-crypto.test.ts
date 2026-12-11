import { describe, expect, it } from 'vitest';
import {
  TokenDecryptionError,
  createTokenCipher,
  resolveTokenMasterSecret,
} from '../lib/token-crypto';

const cipher = createTokenCipher('unit-test-master-secret-0123456789abcdef');

/**
 * Flips one bit of the decoded bytes. (Swapping the last base64url character
 * is not a reliable tamper: its low bits can be padding that decodes to the
 * same bytes, which made this test fail ~1 in 4 runs.)
 */
function flipLastChar(segment: string): string {
  const bytes = Buffer.from(segment, 'base64url');
  const last = bytes.length - 1;
  bytes[last] = (bytes[last] ?? 0) ^ 0x01;
  return bytes.toString('base64url');
}

describe('token-crypto (AES-256-GCM)', () => {
  it('round-trips and uses the v1:iv:tag:cipher format with a fresh IV each time', () => {
    const secret = JSON.stringify({ accessToken: 'ya29.secret', refreshToken: '1//refresh' });
    const a = cipher.encrypt(secret);
    const b = cipher.encrypt(secret);
    expect(a).toMatch(/^v1:[\w-]{16}:[\w-]{22}:[\w-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('ya29');
    expect(cipher.decrypt(a)).toBe(secret);
    expect(cipher.decrypt(b)).toBe(secret);
  });

  it('rejects tampered ciphertext and tampered auth tag', () => {
    const [v, iv, tag, data] = cipher.encrypt('refresh-token-value').split(':') as [
      string,
      string,
      string,
      string,
    ];
    expect(() => cipher.decrypt([v, iv, tag, flipLastChar(data)].join(':'))).toThrow(
      TokenDecryptionError,
    );
    expect(() => cipher.decrypt([v, iv, flipLastChar(tag), data].join(':'))).toThrow(
      TokenDecryptionError,
    );
  });

  it('rejects a wrong key and malformed payloads', () => {
    const payload = cipher.encrypt('access-token');
    const other = createTokenCipher('another-master-secret-0123456789abcdefgh');
    expect(() => other.decrypt(payload)).toThrow(TokenDecryptionError);
    expect(() => cipher.decrypt('v2:a:b:c')).toThrow(TokenDecryptionError);
    expect(() => cipher.decrypt('not-encrypted')).toThrow(TokenDecryptionError);
  });

  it('requires an explicit key in production and derives a distinct dev fallback', () => {
    const jwt = 'jwt-secret-jwt-secret-jwt-secret-0123';
    expect(() =>
      resolveTokenMasterSecret({ NODE_ENV: 'production', JWT_ACCESS_SECRET: jwt }),
    ).toThrow(/OAUTH_TOKEN_ENCRYPTION_KEY/);
    const fallback = resolveTokenMasterSecret({ NODE_ENV: 'development', JWT_ACCESS_SECRET: jwt });
    expect(fallback).toHaveLength(32);
    expect(fallback.toString('utf8')).not.toContain(jwt);
    const explicit = resolveTokenMasterSecret({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: jwt,
      OAUTH_TOKEN_ENCRYPTION_KEY: 'k'.repeat(40),
    });
    expect(explicit.toString('utf8')).toBe('k'.repeat(40));
  });
});
