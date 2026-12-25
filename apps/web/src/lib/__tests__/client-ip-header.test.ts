import { CLIENT_IP_HEADER, verifyClientIp } from '@stratosfera/shared/server';
import { describe, expect, it } from 'vitest';
import { withSignedClientIp } from '../client-ip-header';

const secret = 's'.repeat(32);
const now = new Date('2026-12-26T10:00:00Z');
const onVercel = { secret, trustForwardedFor: true, now };

describe('withSignedClientIp', () => {
  it('signs the forwarded address, replaces a spoofed header and keeps the others', () => {
    const source = new Headers({
      'x-forwarded-for': '203.0.113.7',
      [CLIENT_IP_HEADER]: 'v1,1,198.51.100.1,spoofed',
      cookie: 'a=b',
    });
    const headers = withSignedClientIp(source, onVercel);
    expect(verifyClientIp(headers.get(CLIENT_IP_HEADER) ?? '', secret, now)).toBe('203.0.113.7');
    expect(headers.get('cookie')).toBe('a=b');
  });

  it.each(['203.0.113.7, 198.51.100.1', 'unknown', ''])(
    'drops a spoofed header and signs nothing for x-forwarded-for %j',
    (forwarded) => {
      const source = new Headers({ 'x-forwarded-for': forwarded, [CLIENT_IP_HEADER]: 'spoofed' });
      expect(withSignedClientIp(source, onVercel).has(CLIENT_IP_HEADER)).toBe(false);
    },
  );

  it('signs nothing outside Vercel or without a secret', () => {
    const source = new Headers({ 'x-forwarded-for': '203.0.113.7', [CLIENT_IP_HEADER]: 'spoofed' });
    for (const options of [
      { ...onVercel, trustForwardedFor: false },
      { ...onVercel, secret: undefined },
      { ...onVercel, secret: '' },
    ]) {
      expect(withSignedClientIp(source, options).has(CLIENT_IP_HEADER)).toBe(false);
    }
  });
});
