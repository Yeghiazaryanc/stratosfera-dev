import { type NextRequest, NextResponse } from 'next/server';
import { withSignedClientIp } from '@/lib/client-ip-header';

/**
 * Tells the API which client is calling, for its login rate limits (the API
 * itself only sees Vercel's address). Runs on the Node.js runtime, the only one
 * Next.js supports for `proxy.ts`; the `/api/v1/*` rewrite applies afterwards.
 */
export function proxy(request: NextRequest): NextResponse {
  const headers = withSignedClientIp(request.headers, {
    secret: process.env.EDGE_PROXY_SECRET,
    trustForwardedFor: process.env.VERCEL === '1',
    now: new Date(),
  });
  return NextResponse.next({ request: { headers } });
}

/**
 * Auth routes only. A proxy buffers request bodies (Vercel caps them at 4 MB),
 * so uploads, voice notes and the inbox event stream must never match.
 *
 * Spelled out for both cases: the matcher is case-sensitive, but the rewrite and
 * Express are not, so `/api/v1/AUTH/login` would otherwise arrive unsigned.
 */
export const config = {
  matcher: '/:api([Aa][Pp][Ii])/:version([Vv]1)/:auth([Aa][Uu][Tt][Hh])/:path*',
};
