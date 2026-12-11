import { AppError, type MemberRole } from '@stratosfera/shared';
import type { Request } from 'express';

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: MemberRole;
}

/** Returns the verified auth context; only valid behind `requireAuth`. */
export function getAuth(req: Request): AuthContext {
  if (req.auth === undefined) {
    throw new AppError('UNAUTHENTICATED', 'Authentication required');
  }
  return req.auth;
}
