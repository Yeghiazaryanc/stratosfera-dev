import type { NextConfig } from 'next';
import { z } from 'zod';
import { buildSecurityHeaders } from './src/lib/security-headers';

/** Empty env vars (e.g. `NEXT_PUBLIC_SENTRY_DSN=`) count as unset. */
const optionalNonEmpty = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v));

const WebEnvSchema = z.object({
  API_INTERNAL_URL: z.url().default('http://localhost:4000'),
  NEXT_PUBLIC_API_URL: optionalNonEmpty.pipe(z.url().optional()),
  NEXT_PUBLIC_SENTRY_DSN: optionalNonEmpty.pipe(z.url().optional()),
});

const env = WebEnvSchema.parse({
  API_INTERNAL_URL: process.env.API_INTERNAL_URL,
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
});
const apiInternalUrl = env.API_INTERNAL_URL.replace(/\/+$/, '');
const isDev = process.env.NODE_ENV !== 'production';

const securityHeaders = buildSecurityHeaders({
  apiUrl: env.NEXT_PUBLIC_API_URL ?? (isDev ? apiInternalUrl : 'https://api.stratosfera.io'),
  ...(env.NEXT_PUBLIC_SENTRY_DSN !== undefined && { sentryDsn: env.NEXT_PUBLIC_SENTRY_DSN }),
  isDev,
});

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  typedRoutes: true,
  // Workspace package ships TypeScript source.
  transpilePackages: ['@stratosfera/shared'],
  experimental: {
    /**
     * Rewrites buffer the request body up to this size before proxying (default
     * 10 MB, then the body is truncated and the API connection resets). Sandbox
     * voice notes may be 10 MB plus multipart overhead, so leave headroom; the
     * API still enforces the exact per-kind limits with a 413 envelope.
     */
    proxyClientMaxBodySize: '12mb',
  },
  /**
   * Same-origin API: the browser only ever talks to the web origin, so auth
   * cookies are first-party (Safari ITP / Chrome third-party cookie safe).
   */
  rewrites() {
    return Promise.resolve([
      { source: '/api/v1/:path*', destination: `${apiInternalUrl}/api/v1/:path*` },
    ]);
  },
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders }]);
  },
};

export default nextConfig;
