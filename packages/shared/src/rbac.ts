import { z } from 'zod';

export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'AGENT'] as const;
export const MemberRoleSchema = z.enum(MEMBER_ROLES);
export type MemberRole = z.infer<typeof MemberRoleSchema>;

export const ALL_ROLES: readonly MemberRole[] = MEMBER_ROLES;
export const MANAGER_ROLES: readonly MemberRole[] = ['OWNER', 'ADMIN'];

/** Permission matrix (Phase 1 + Phase 2 knowledge base + Sprint 1C templates + Sprint 2A bookings). */
export const PERMISSIONS = {
  'workspace:read': ALL_ROLES,
  'workspace:write': MANAGER_ROLES,
  'aiConfig:read': ALL_ROLES,
  'aiConfig:write': MANAGER_ROLES,
  'services:read': ALL_ROLES,
  'services:write': MANAGER_ROLES,
  'sandbox:use': ALL_ROLES,
  'knowledge:read': ALL_ROLES,
  'knowledge:write': MANAGER_ROLES,
  'team:manage': MANAGER_ROLES,
  'dashboard:read': ALL_ROLES,
  'templates:read': ALL_ROLES,
  'templates:apply': MANAGER_ROLES,
  'bookings:read': ALL_ROLES,
  'bookings:write': ALL_ROLES,
  'resources:read': ALL_ROLES,
  'resources:write': MANAGER_ROLES,
  'calendar:read': ALL_ROLES,
  'calendar:manage': MANAGER_ROLES,
  'billing:read': ALL_ROLES,
  'billing:manage': MANAGER_ROLES,
  'feedback:submit': ALL_ROLES,
} as const satisfies Readonly<Record<string, readonly MemberRole[]>>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(role: MemberRole, permission: Permission): boolean {
  const allowed: readonly MemberRole[] = PERMISSIONS[permission];
  return allowed.includes(role);
}

/**
 * Team-management policy: OWNER may assign any role; ADMIN may only assign
 * AGENT (never elevate anyone to ADMIN/OWNER); AGENT may assign nothing.
 */
export function canAssignRole(actor: MemberRole, target: MemberRole): boolean {
  switch (actor) {
    case 'OWNER':
      return true;
    case 'ADMIN':
      return target === 'AGENT';
    case 'AGENT':
      return false;
  }
}
