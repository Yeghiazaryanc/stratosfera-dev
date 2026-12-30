import { z } from 'zod';

export interface SecurityHeaderEntry {
  key: string;
  value: string;
}

export interface SecurityHeadersOptions {
  apiUrl: string;
  sentryDsn?: string;
  isDev: boolean;
}

/**
 * Third-party hosts the on-demand SDKs need. Neither Paddle nor Meta publishes
 * an official CSP list, so these are the hosts the SDKs are known to use.
 * Both Paddle environments are allowed because the API picks one at runtime.
 * The apex `facebook.com` is listed separately: CSP wildcards skip the apex.
 */
const PADDLE_HOSTS = {
  script: ['https://cdn.paddle.com'],
  style: ['https://cdn.paddle.com'],
  connect: [
    'https://cdn.paddle.com',
    'https://checkout-service.paddle.com',
    'https://sandbox-checkout-service.paddle.com',
  ],
  frame: ['https://buy.paddle.com', 'https://sandbox-buy.paddle.com'],
} as const;

const META_HOSTS = {
  script: ['https://connect.facebook.net'],
  connect: [
    'https://connect.facebook.net',
    'https://graph.facebook.com',
    'https://facebook.com',
    'https://*.facebook.com',
  ],
  frame: ['https://facebook.com', 'https://*.facebook.com'],
} as const;

/** Throws on an invalid URL: misconfiguration must fail the build, not weaken the policy. */
function toOrigin(rawUrl: string): string {
  return new URL(z.url().parse(rawUrl)).origin;
}

export function buildContentSecurityPolicy(options: SecurityHeadersOptions): string {
  const scriptSrc = [
    "'self'",
    // Next.js inlines bootstrap scripts; without per-request nonces this is required.
    "'unsafe-inline'",
    ...(options.isDev ? ["'unsafe-eval'"] : []),
    ...META_HOSTS.script,
    ...PADDLE_HOSTS.script,
  ];

  const connectSrc = [
    "'self'",
    toOrigin(options.apiUrl),
    ...(options.sentryDsn === undefined ? [] : [toOrigin(options.sentryDsn)]),
    ...META_HOSTS.connect,
    ...PADDLE_HOSTS.connect,
    ...(options.isDev ? ['ws:', 'wss:'] : []),
  ];

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    `style-src 'self' 'unsafe-inline' ${PADDLE_HOSTS.style.join(' ')}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${[...new Set(connectSrc)].join(' ')}`,
    `frame-src ${[...META_HOSTS.frame, ...PADDLE_HOSTS.frame].join(' ')}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(options.isDev ? [] : ['upgrade-insecure-requests']),
  ];

  return directives.join('; ');
}

export function buildSecurityHeaders(options: SecurityHeadersOptions): SecurityHeaderEntry[] {
  return [
    { key: 'Content-Security-Policy', value: buildContentSecurityPolicy(options) },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
  ];
}
