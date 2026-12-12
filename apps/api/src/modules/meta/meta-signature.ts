import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

const SIGNATURE_PREFIX = 'sha256=';
const MOCK_SECRET_INFO = 'stratosfera:meta-webhook-mock:v1';
const MOCK_VERIFY_INFO = 'stratosfera:meta-verify-token-mock:v1';

/** `sha256=<hex HMAC-SHA256(secret, rawBody)>` — exactly what Meta sends in `X-Hub-Signature-256`. */
export function signMetaPayload(rawBody: Buffer | string, secret: string): string {
  return `${SIGNATURE_PREFIX}${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

/**
 * Constant-time verification over the exact raw request bytes. Missing,
 * malformed or wrong-length headers fail closed.
 */
export function verifyMetaSignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
): boolean {
  if (!header?.startsWith(SIGNATURE_PREFIX)) return false;
  const provided = header.slice(SIGNATURE_PREFIX.length);
  if (!/^[0-9a-f]{64}$/iu.test(provided)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(provided, 'hex'));
}

/** Constant-time string comparison (verify token). Length mismatch → false. */
export function safeEqualString(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(left, right);
}

function derive(master: string, info: string): string {
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, 32)).toString('hex');
}

export interface MetaWebhookSecrets {
  /** HMAC key for `X-Hub-Signature-256`. */
  appSecret: string;
  /** Token for the `GET` subscription challenge. */
  verifyToken: string;
}

/**
 * Graph mode uses the real app secret / verify token (env validation makes
 * them required). Mock mode without them derives deterministic secrets from
 * `JWT_ACCESS_SECRET`, so signature verification is NEVER bypassed — the demo
 * simulator signs its payloads with the same derived secret.
 */
export function resolveMetaWebhookSecrets(env: {
  META_APP_SECRET?: string | undefined;
  META_WEBHOOK_VERIFY_TOKEN?: string | undefined;
  JWT_ACCESS_SECRET: string;
}): MetaWebhookSecrets {
  return {
    appSecret: env.META_APP_SECRET ?? derive(env.JWT_ACCESS_SECRET, MOCK_SECRET_INFO),
    verifyToken: env.META_WEBHOOK_VERIFY_TOKEN ?? derive(env.JWT_ACCESS_SECRET, MOCK_VERIFY_INFO),
  };
}
