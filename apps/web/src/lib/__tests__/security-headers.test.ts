import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy, buildSecurityHeaders } from '../security-headers';

const PROD = { apiUrl: 'https://api.stratosfera.io/api/v1', isDev: false };
const DEV = { apiUrl: 'http://localhost:4000', isDev: true };

/** Parses a policy into `directive -> sources` for precise assertions. */
function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((part) => {
      const [name = '', ...sources] = part.trim().split(/\s+/u);
      return [name, sources];
    }),
  );
}

describe('buildContentSecurityPolicy', () => {
  it('omits unsafe-eval and websocket sources in production and upgrades insecure requests', () => {
    const csp = buildContentSecurityPolicy(PROD);
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain('ws:');
    expect(directives(csp).has('upgrade-insecure-requests')).toBe(true);
  });

  it('allows unsafe-eval and websockets in development only', () => {
    const d = directives(buildContentSecurityPolicy(DEV));
    expect(d.get('script-src')).toContain("'unsafe-eval'");
    expect(d.get('connect-src')).toEqual(expect.arrayContaining(['ws:', 'wss:']));
    expect(d.has('upgrade-insecure-requests')).toBe(false);
  });

  it.each([PROD, DEV])('denies framing and plugins (isDev=$isDev)', (options) => {
    const d = directives(buildContentSecurityPolicy(options));
    expect(d.get('frame-ancestors')).toEqual(["'none'"]);
    expect(d.get('object-src')).toEqual(["'none'"]);
    expect(d.get('default-src')).toEqual(["'self'"]);
  });

  it('adds the API origin (not the full URL) to connect-src', () => {
    const connect = directives(buildContentSecurityPolicy(PROD)).get('connect-src');
    expect(connect).toContain('https://api.stratosfera.io');
    expect(connect).not.toContain('https://api.stratosfera.io/api/v1');
  });

  it('adds the Sentry origin only when a DSN is configured', () => {
    const without = buildContentSecurityPolicy(PROD);
    expect(without).not.toContain('sentry.io');
    const withDsn = directives(
      buildContentSecurityPolicy({ ...PROD, sentryDsn: 'https://abc@o1.ingest.sentry.io/42' }),
    );
    expect(withDsn.get('connect-src')).toContain('https://o1.ingest.sentry.io');
  });

  it('allows the Paddle and Meta SDK hosts, including the apex facebook.com', () => {
    const d = directives(buildContentSecurityPolicy(PROD));
    expect(d.get('script-src')).toEqual(
      expect.arrayContaining(['https://connect.facebook.net', 'https://cdn.paddle.com']),
    );
    expect(d.get('style-src')).toContain('https://cdn.paddle.com');
    expect(d.get('connect-src')).toEqual(
      expect.arrayContaining([
        'https://facebook.com',
        'https://*.facebook.com',
        'https://checkout-service.paddle.com',
        'https://sandbox-checkout-service.paddle.com',
      ]),
    );
    expect(d.get('frame-src')).toEqual([
      'https://facebook.com',
      'https://*.facebook.com',
      'https://buy.paddle.com',
      'https://sandbox-buy.paddle.com',
    ]);
  });

  it('throws on an invalid URL instead of silently weakening the policy', () => {
    expect(() => buildContentSecurityPolicy({ ...PROD, apiUrl: 'not a url' })).toThrow();
    expect(() => buildContentSecurityPolicy({ ...PROD, sentryDsn: 'nope' })).toThrow();
  });
});

describe('buildSecurityHeaders', () => {
  it('returns the full header set with exact values', () => {
    const headers = new Map(buildSecurityHeaders(PROD).map((h) => [h.key, h.value]));
    expect([...headers.keys()]).toEqual([
      'Content-Security-Policy',
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
      'Permissions-Policy',
    ]);
    expect(headers.get('Content-Security-Policy')).toBe(buildContentSecurityPolicy(PROD));
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('X-Frame-Options')).toBe('DENY');
    expect(headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('Permissions-Policy')).toBe('camera=(), microphone=(self), geolocation=()');
  });
});
