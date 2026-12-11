import type { NextConfig } from 'next';
import { z } from 'zod';

const WebEnvSchema = z.object({
  API_INTERNAL_URL: z.url().default('http://localhost:4000'),
});

const env = WebEnvSchema.parse({ API_INTERNAL_URL: process.env.API_INTERNAL_URL });
const apiInternalUrl = env.API_INTERNAL_URL.replace(/\/+$/, '');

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
};

export default nextConfig;
