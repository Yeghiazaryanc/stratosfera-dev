import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';

/**
 * Client IP handed from the web tier to the API.
 *
 * Browser requests reach the API through Vercel, so the API only sees a Vercel
 * address. The web tier therefore sends `v1,<unix seconds>,<ip>,<hmac>`, signed
 * with a secret both sides share. The secret itself is never transmitted.
 */
export const CLIENT_IP_HEADER = 'x-stratosfera-client-ip';
export const EDGE_PROXY_SECRET_MIN_LENGTH = 32;
export const CLIENT_IP_MAX_AGE_SECONDS = 120;

const VERSION = 'v1';
const HEADER_RE = /^v1,(\d{1,12}),([0-9A-Fa-f:.]{2,45}),([0-9a-f]{64})$/;
const SignedClientIpSchema = z
  .string()
  .regex(HEADER_RE)
  .transform((header) => header.split(','))
  .pipe(z.tuple([z.literal(VERSION), z.string(), z.string(), z.string()]));

/** The eight 16-bit groups of a valid IPv6 literal, as lowercase hex without padding. */
function ipv6Groups(ip: string): string[] {
  // The URL parser yields the canonical form (compressed, lowercase, no dotted tail).
  const canonical = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const [head = '', tail] = canonical.split('::');
  const headGroups = head === '' ? [] : head.split(':');
  if (tail === undefined) return headGroups;
  const tailGroups = tail === '' ? [] : tail.split(':');
  const missing = 8 - headGroups.length - tailGroups.length;
  return [...headGroups, ...Array.from({ length: missing }, () => '0'), ...tailGroups];
}

/**
 * Exactly one IP address in canonical form, otherwise `null` (lists, ports,
 * whitespace and zone ids are rejected). IPv4-mapped IPv6 becomes plain IPv4.
 */
export function parseClientIp(value: string): string | null {
  if (value.includes('%')) return null;
  const family = isIP(value);
  if (family === 0) return null;
  if (family === 4) return value;
  const groups = ipv6Groups(value);
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    return groups
      .slice(6)
      .map((g) => Number.parseInt(g, 16))
      .flatMap((n) => [n >> 8, n & 0xff])
      .join('.');
  }
  return new URL(`http://[${value}]`).hostname.slice(1, -1);
}

/** Rate-limit identity of an address: IPv4 as is, IPv6 by its /64 (one customer network). */
export function rateLimitIpKey(ip: string): string {
  const parsed = parseClientIp(ip);
  if (parsed === null) return 'unknown';
  if (isIP(parsed) === 4) return parsed;
  return `${ipv6Groups(parsed).slice(0, 4).join(':')}::/64`;
}

function signature(secret: string, timestamp: string, ip: string): Buffer {
  return createHmac('sha256', secret)
    .update(`stratosfera-client-ip:${VERSION}:${timestamp}:${ip}`)
    .digest();
}

export function signClientIp(ip: string, secret: string, now: Date): string {
  const timestamp = String(Math.floor(now.getTime() / 1000));
  return [VERSION, timestamp, ip, signature(secret, timestamp, ip).toString('hex')].join(',');
}

/** The signed address in canonical form, or `null` when malformed, forged or stale. */
export function verifyClientIp(header: string, secret: string, now: Date): string | null {
  const parsed = SignedClientIpSchema.safeParse(header);
  if (!parsed.success) return null;
  const [, timestamp, ip, mac] = parsed.data;
  if (!timingSafeEqual(Buffer.from(mac, 'hex'), signature(secret, timestamp, ip))) return null;
  const ageSeconds = Math.abs(now.getTime() / 1000 - Number(timestamp));
  return ageSeconds <= CLIENT_IP_MAX_AGE_SECONDS ? parseClientIp(ip) : null;
}
