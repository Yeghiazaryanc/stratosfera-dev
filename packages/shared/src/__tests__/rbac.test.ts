import { describe, expect, it } from 'vitest';
import { canAssignRole, hasPermission } from '../rbac';

describe('canAssignRole', () => {
  it('lets OWNER assign any role', () => {
    expect(canAssignRole('OWNER', 'OWNER')).toBe(true);
    expect(canAssignRole('OWNER', 'ADMIN')).toBe(true);
    expect(canAssignRole('OWNER', 'AGENT')).toBe(true);
  });

  it('lets ADMIN assign AGENT only — never elevate', () => {
    expect(canAssignRole('ADMIN', 'AGENT')).toBe(true);
    expect(canAssignRole('ADMIN', 'ADMIN')).toBe(false);
    expect(canAssignRole('ADMIN', 'OWNER')).toBe(false);
  });

  it('denies AGENT', () => {
    expect(canAssignRole('AGENT', 'AGENT')).toBe(false);
  });
});

describe('hasPermission', () => {
  it('matches the Phase 1 matrix', () => {
    expect(hasPermission('AGENT', 'services:read')).toBe(true);
    expect(hasPermission('AGENT', 'sandbox:use')).toBe(true);
    expect(hasPermission('AGENT', 'services:write')).toBe(false);
    expect(hasPermission('AGENT', 'aiConfig:write')).toBe(false);
    expect(hasPermission('ADMIN', 'workspace:write')).toBe(true);
  });
});
