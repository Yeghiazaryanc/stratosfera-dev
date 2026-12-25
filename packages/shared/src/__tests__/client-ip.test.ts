import { describe, expect, it } from 'vitest';
import {
  CLIENT_IP_MAX_AGE_SECONDS,
  parseClientIp,
  rateLimitIpKey,
  signClientIp,
  verifyClientIp,
} from '../server';

const SECRET = 's'.repeat(32);
const NOW = new Date('2026-12-26T10:00:00Z');
const after = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe('parseClientIp', () => {
  it('returns one canonical address', () => {
    expect(parseClientIp('203.0.113.7')).toBe('203.0.113.7');
    expect(parseClientIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(parseClientIp('2001:0DB8:0:0:0:0:0:1')).toBe('2001:db8::1');
    expect(parseClientIp('::1')).toBe('::1');
  });

  it.each([
    '',
    'unknown',
    ' 203.0.113.7',
    '203.0.113.7 ',
    '203.0.113.7, 198.51.100.1',
    '203.0.113.7,198.51.100.1',
    '203.0.113.7:443',
    '203.0.113.7\r\nx: y',
    '[2001:db8::1]',
    'fe80::1%eth0',
    '999.1.1.1',
  ])('rejects %j', (value) => {
    expect(parseClientIp(value)).toBeNull();
  });
});

describe('rateLimitIpKey', () => {
  it('groups IPv6 by /64 and keeps IPv4 addresses apart', () => {
    expect(rateLimitIpKey('2001:db8:1:2::1')).toBe(rateLimitIpKey('2001:db8:1:2:ffff:1:2:3'));
    expect(rateLimitIpKey('2001:db8:1:2::1')).not.toBe(rateLimitIpKey('2001:db8:1:3::1'));
    expect(rateLimitIpKey('203.0.113.7')).not.toBe(rateLimitIpKey('203.0.113.8'));
    expect(rateLimitIpKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitIpKey('')).toBe('unknown');
  });
});

describe('signed client IP', () => {
  it.each(['203.0.113.7', '2001:db8::1'])('round-trips %s without exposing the secret', (ip) => {
    const header = signClientIp(ip, SECRET, NOW);
    expect(header).not.toContain(SECRET);
    expect(verifyClientIp(header, SECRET, NOW)).toBe(ip);
  });

  it('accepts clock skew up to the limit, in both directions', () => {
    const header = signClientIp('203.0.113.7', SECRET, NOW);
    for (const sign of [1, -1]) {
      expect(verifyClientIp(header, SECRET, after(sign * CLIENT_IP_MAX_AGE_SECONDS))).toBe(
        '203.0.113.7',
      );
      expect(
        verifyClientIp(header, SECRET, after(sign * (CLIENT_IP_MAX_AGE_SECONDS + 1))),
      ).toBeNull();
    }
  });

  it('rejects forged and malformed headers', () => {
    const header = signClientIp('203.0.113.7', SECRET, NOW);
    const [version = '', timestamp = '', , mac = ''] = header.split(',');
    for (const bad of [
      '',
      '203.0.113.7',
      header.replace('203.0.113.7', '203.0.113.8'),
      [version, String(Number(timestamp) + 1), '203.0.113.7', mac].join(','),
      header.slice(0, -1),
      `${header}, ${header}`,
      signClientIp('203.0.113.7', 'x'.repeat(32), NOW),
      signClientIp('not-an-ip', SECRET, NOW),
    ]) {
      expect(verifyClientIp(bad, SECRET, NOW)).toBeNull();
    }
  });
});
