import { describe, expect, it } from 'vitest';
import {
  canAssignRole,
  canRemoveMember,
  permissionsForScopes,
  PERMISSIONS,
  roleCan,
  ROLE_PERMISSIONS,
} from './index';

describe('role permission matrix', () => {
  it('gives owners every permission', () => {
    for (const p of PERMISSIONS) expect(roleCan('OWNER', p)).toBe(true);
  });

  it('keeps destructive org permissions with owners only', () => {
    expect(roleCan('ADMIN', 'org:delete')).toBe(false);
    expect(roleCan('ADMIN', 'billing:manage')).toBe(false);
    expect(roleCan('ADMIN', 'members:manage')).toBe(true);
  });

  it('does not let viewers chat or manage anything', () => {
    expect(roleCan('VIEWER', 'chat:use')).toBe(false);
    const managed = [...ROLE_PERMISSIONS.VIEWER].filter((p) => p.endsWith(':manage'));
    expect(managed).toEqual([]);
  });

  it('lets members chat but not manage providers or keys', () => {
    expect(roleCan('MEMBER', 'chat:use')).toBe(true);
    expect(roleCan('MEMBER', 'providers:manage')).toBe(false);
    expect(roleCan('MEMBER', 'api_keys:manage')).toBe(false);
  });

  it('treats a missing role as no access', () => {
    expect(roleCan(null, 'org:read')).toBe(false);
    expect(roleCan(undefined, 'org:read')).toBe(false);
  });
});

describe('member management rules', () => {
  it('only owners grant or revoke ownership', () => {
    expect(canAssignRole('OWNER', 'ADMIN', 'OWNER')).toBe(true);
    expect(canAssignRole('ADMIN', 'MEMBER', 'OWNER')).toBe(false);
    expect(canAssignRole('ADMIN', 'OWNER', 'MEMBER')).toBe(false);
    expect(canAssignRole('ADMIN', 'MEMBER', 'DEVELOPER')).toBe(true);
    expect(canAssignRole('DEVELOPER', 'MEMBER', 'VIEWER')).toBe(false);
  });

  it('only owners remove owners', () => {
    expect(canRemoveMember('ADMIN', 'OWNER')).toBe(false);
    expect(canRemoveMember('OWNER', 'OWNER')).toBe(true);
    expect(canRemoveMember('ADMIN', 'MEMBER')).toBe(true);
    expect(canRemoveMember('MEMBER', 'VIEWER')).toBe(false);
  });
});

describe('API key scopes', () => {
  it('maps scopes to the narrow permissions they grant', () => {
    const perms = permissionsForScopes(['chat']);
    expect(perms.has('chat:use')).toBe(true);
    expect(perms.has('embeddings:use')).toBe(false);
    expect(perms.has('providers:manage')).toBe(false);
  });
});
