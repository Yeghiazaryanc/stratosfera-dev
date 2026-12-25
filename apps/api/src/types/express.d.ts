import type { AuthContext } from '../modules/auth/auth-context';

declare global {
  namespace Express {
    interface Request {
      /** Set by correlationIdMiddleware for every request. */
      correlationId: string;
      /** Set by requireAuth after the access token is verified. */
      auth?: AuthContext;
      /** Set by clientIpMiddleware (auth routes); `null` when unknown. */
      clientIp?: string | null;
    }
  }
}

export {};
