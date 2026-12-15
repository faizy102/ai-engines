import type { ApiKeyScope, OrgRole } from '@xy/shared';

/**
 * Permission catalog. The backend is the enforcement point; the web app imports the same
 * matrix only to hide controls a user cannot use.
 *
 * Phase 2+ permissions (agents, knowledge, tools) are declared now so role semantics stay
 * stable as modules land.
 */
export const PERMISSIONS = [
  'org:read',
  'org:update',
  'org:delete',
  'members:read',
  'members:manage',
  'providers:read',
  'providers:manage',
  'models:read',
  'models:manage',
  'chat:use',
  'embeddings:use',
  'translation:use',
  'ai_translation:use',
  'translation:manage',
  'api_keys:read',
  'api_keys:manage',
  'usage:read',
  'audit:read',
  'agents:read',
  'agents:manage',
  'knowledge:read',
  'knowledge:manage',
  'tools:read',
  'tools:manage',
  'billing:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = new Set<Permission>(PERMISSIONS);
const without = (...excluded: Permission[]) => new Set(PERMISSIONS.filter((p) => !excluded.includes(p)));

export const ROLE_PERMISSIONS: Record<OrgRole, ReadonlySet<Permission>> = {
  OWNER: ALL,
  ADMIN: without('org:delete', 'billing:manage'),
  DEVELOPER: new Set<Permission>([
    'org:read',
    'members:read',
    'providers:read',
    'models:read',
    'chat:use',
    'embeddings:use',
    'translation:use',
    'ai_translation:use',
    'translation:manage',
    'api_keys:read',
    'api_keys:manage',
    'usage:read',
    'agents:read',
    'agents:manage',
    'knowledge:read',
    'tools:read',
    'tools:manage',
  ]),
  AGENT_MANAGER: new Set<Permission>([
    'org:read',
    'members:read',
    'providers:read',
    'models:read',
    'chat:use',
    'translation:use',
    'ai_translation:use',
    'translation:manage',
    'usage:read',
    'agents:read',
    'agents:manage',
    'knowledge:read',
    'knowledge:manage',
    'tools:read',
  ]),
  MEMBER: new Set<Permission>([
    'org:read',
    'members:read',
    'models:read',
    'chat:use',
    'translation:use',
    'ai_translation:use',
    'agents:read',
    'knowledge:read',
  ]),
  VIEWER: new Set<Permission>(['org:read', 'members:read', 'models:read', 'usage:read', 'agents:read', 'knowledge:read']),
};

/** API keys carry scopes; each scope grants exactly these permissions. */
export const API_KEY_SCOPE_PERMISSIONS: Record<ApiKeyScope, ReadonlySet<Permission>> = {
  chat: new Set<Permission>(['chat:use', 'models:read']),
  embeddings: new Set<Permission>(['embeddings:use', 'models:read']),
  'models:read': new Set<Permission>(['models:read']),
  translate: new Set<Permission>(['translation:use']),
  ai_translate: new Set<Permission>(['ai_translation:use']),
};

export function permissionsForRole(role: OrgRole): ReadonlySet<Permission> {
  return ROLE_PERMISSIONS[role];
}

export function permissionsForScopes(scopes: readonly ApiKeyScope[]): ReadonlySet<Permission> {
  const out = new Set<Permission>();
  for (const scope of scopes) {
    for (const p of API_KEY_SCOPE_PERMISSIONS[scope] ?? []) out.add(p);
  }
  return out;
}

export function roleCan(role: OrgRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].has(permission);
}

/** Role ordering used for "who may change whom" decisions. Higher is more privileged. */
export const ROLE_RANK: Record<OrgRole, number> = {
  OWNER: 100,
  ADMIN: 80,
  DEVELOPER: 50,
  AGENT_MANAGER: 50,
  MEMBER: 20,
  VIEWER: 10,
};

/**
 * Whether `actor` may assign `targetRole` to a member who currently holds `currentRole`.
 * Only owners may grant or revoke ownership; admins may not touch owners or other admins'
 * ownership status, and nobody below admin manages members at all.
 */
export function canAssignRole(actor: OrgRole, currentRole: OrgRole | null, targetRole: OrgRole): boolean {
  if (!roleCan(actor, 'members:manage')) return false;
  if (actor === 'OWNER') return true;
  if (targetRole === 'OWNER' || currentRole === 'OWNER') return false;
  return true;
}

export function canRemoveMember(actor: OrgRole, targetRole: OrgRole): boolean {
  if (!roleCan(actor, 'members:manage')) return false;
  if (targetRole === 'OWNER') return actor === 'OWNER';
  return true;
}
