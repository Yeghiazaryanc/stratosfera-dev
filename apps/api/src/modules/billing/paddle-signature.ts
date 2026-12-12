import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';

/** Paddle rejects nothing for us: we reject signatures older / newer than this. */
export const PADDLE_SIGNATURE_TOLERANCE_SEC = 300;
const MOCK_SECRET_INFO = 'stratosfera:paddle-webhook-mock:v1';
const TS_PATTERN = /^\d{1,12}$/u;
const H1_PATTERN = /^[0-9a-f]{64}$/iu;

export type PaddleSignatureFailure = 'missing' | 'malformed' | 'stale' | 'mismatch';
export type PaddleSignatureResult = { ok: true } | { ok: false; reason: PaddleSignatureFailure };

function hmacHex(secret: string, ts: string, rawBody: Buffer | string): Buffer {
  return createHmac('sha256', secret).update(`${ts}:`).update(rawBody).digest();
}

/** `ts=<unix>;h1=<hex HMAC-SHA256(secret, "<ts>:<rawBody>")>` — the `Paddle-Signature` header. */
export function signPaddlePayload(
  rawBody: Buffer | string,
  secret: string,
  timestampSec: number,
): string {
  const ts = String(Math.floor(timestampSec));
  return `ts=${ts};h1=${hmacHex(secret, ts, rawBody).toString('hex')}`;
}

/**
 * Constant-time verification over the exact raw request bytes, with a replay
 * window of ±`PADDLE_SIGNATURE_TOLERANCE_SEC`. Several `h1` values (secret
 * rotation) are accepted if any matches. Everything else fails closed.
 */
export function verifyPaddleSignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
  nowMs: number,
): PaddleSignatureResult {
  if (header === undefined || header.trim() === '') return { ok: false, reason: 'missing' };
  let ts: string | null = null;
  const signatures: Buffer[] = [];
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) return { ok: false, reason: 'malformed' };
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 'ts') {
      if (ts !== null || !TS_PATTERN.test(value)) return { ok: false, reason: 'malformed' };
      ts = value;
    } else if (key === 'h1') {
      if (!H1_PATTERN.test(value)) return { ok: false, reason: 'malformed' };
      signatures.push(Buffer.from(value, 'hex'));
    }
  }
  if (ts === null || signatures.length === 0) return { ok: false, reason: 'malformed' };
  const ageSec = Math.abs(Math.floor(nowMs / 1000) - Number(ts));
  if (ageSec > PADDLE_SIGNATURE_TOLERANCE_SEC) return { ok: false, reason: 'stale' };
  const expected = hmacHex(secret, ts, rawBody);
  // Compare against every candidate (no early exit on the first match).
  let matched = false;
  for (const candidate of signatures) {
    if (timingSafeEqual(expected, candidate)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: 'mismatch' };
}

/**
 * Paddle mode uses the configured notification secret (required by the env
 * schema). Mock mode derives a deterministic secret from `JWT_ACCESS_SECRET`,
 * so signature verification is NEVER bypassed — the mock provider signs its
 * simulated events with the same secret.
 */
export function resolvePaddleWebhookSecret(env: {
  PADDLE_WEBHOOK_SECRET?: string | undefined;
  JWT_ACCESS_SECRET: string;
}): string {
  return (
    env.PADDLE_WEBHOOK_SECRET ??
    Buffer.from(
      hkdfSync('sha256', env.JWT_ACCESS_SECRET, Buffer.alloc(0), MOCK_SECRET_INFO, 32),
    ).toString('hex')
  );
}
