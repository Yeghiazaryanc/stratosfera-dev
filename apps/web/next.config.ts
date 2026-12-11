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
