import type { AuthContext } from '../modules/auth/auth-context';

declare global {
  namespace Express {
    interface Request {
      /** Set by correlationIdMiddleware for every request. */
      correlationId: string;
      /** Set by requireAuth after the access token is verified. */
      auth?: AuthContext;
    }
  }
}

export {};
