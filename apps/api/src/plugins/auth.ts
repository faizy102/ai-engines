import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { hashApiKey, looksLikeApiKey, verifyAccessToken } from '@xy/authentication';
import { permissionsForRole, permissionsForScopes, type Permission } from '@xy/permissions';
import type { ApiKeyScope, OrgRole, PlatformRole, RequestSource } from '@xy/shared';
import type { AppDeps } from '../deps';
import { AppError, forbidden, unauthenticated } from '../lib/errors';

export type AuthState =
  | { kind: 'none'; error?: 'expired' | 'invalid' | 'revoked' }
  | { kind: 'user'; userId: string; familyId: string; platformRole: PlatformRole }
  | { kind: 'apiKey'; apiKeyId: string; organizationId: string; scopes: ApiKeyScope[]; name: string };

export interface TenantContext {
  organizationId: string;
  /** null for API keys. */
  role: OrgRole | null;
  permissions: ReadonlySet<Permission>;
  userId: string | null;
  apiKeyId: string | null;
  isSuperAdmin: boolean;
  source: RequestSource;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDeps;
  }
  interface FastifyRequest {
    auth: AuthState;
    tenantCache: TenantContext | null;
  }
}

export const REVOKED_FAMILY_PREFIX = 'xy:revoked-family:';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function jwtConfig(deps: AppDeps) {
  return {
    secret: deps.env.JWT_SECRET,
    ttlSeconds: deps.env.ACCESS_TOKEN_TTL_SECONDS,
    issuer: 'xy-ai',
    audience: 'xy-ai-api',
  };
}

/**
 * Resolves the caller's identity on every request (never throws). Route handlers then call
 * requireUser / requireTenant / requireSuperAdmin, which do throw.
 */
export const authPlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('auth', null as never);
  app.decorateRequest('tenantCache', null);

  app.addHook('onRequest', async (request) => {
    request.auth = { kind: 'none' };
    request.tenantCache = null;
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return;
    const token = header.slice(7).trim();
    const { deps } = app;

    if (looksLikeApiKey(token)) {
      const key = await deps.db.apiKey.findUnique({ where: { keyHash: hashApiKey(token, deps.env.API_KEY_PEPPER) } });
      const now = Date.now();
      if (!key || key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= now)) {
        request.auth = { kind: 'none', error: 'invalid' };
        return;
      }
      request.auth = {
        kind: 'apiKey',
        apiKeyId: key.id,
        organizationId: key.organizationId,
        scopes: key.scopes as ApiKeyScope[],
        name: key.name,
      };
      if (!key.lastUsedAt || now - key.lastUsedAt.getTime() > 60_000) {
        void deps.db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date(now) } }).catch(() => undefined);
      }
      return;
    }

    const res = await verifyAccessToken(token, jwtConfig(deps));
    if (!res.ok) {
      request.auth = { kind: 'none', error: res.reason };
      return;
    }
    if ((await deps.redis.exists(REVOKED_FAMILY_PREFIX + res.claims.sid)) === 1) {
      request.auth = { kind: 'none', error: 'revoked' };
      return;
    }
    request.auth = { kind: 'user', userId: res.claims.sub, familyId: res.claims.sid, platformRole: res.claims.role };
  });
});

export function requireUser(request: FastifyRequest): Extract<AuthState, { kind: 'user' }> {
  const auth = request.auth;
  if (auth.kind === 'user') return auth;
  if (auth.kind === 'apiKey') throw forbidden('This endpoint requires a user session, not an API key');
  if (auth.error === 'expired') throw new AppError('TOKEN_EXPIRED', 'Access token expired');
  throw unauthenticated(auth.error ? 'Invalid or revoked credentials' : 'Authentication required');
}

/**
 * Establishes the organization context and checks one permission. For user sessions the
 * X-Organization-Id header only *selects* the organization: membership and role are read from
 * the database on every request, so the header can never grant access. Platform super admins
 * get no implicit access to organizations they are not members of.
 */
export async function requireTenant(
  request: FastifyRequest,
  permission: Permission,
  options: { allowApiKey?: boolean } = {},
): Promise<TenantContext> {
  const ctx = request.tenantCache ?? (await resolveTenant(request, options.allowApiKey ?? false));
  request.tenantCache = ctx;
  if (!ctx.permissions.has(permission)) throw forbidden();
  return ctx;
}

async function resolveTenant(request: FastifyRequest, allowApiKey: boolean): Promise<TenantContext> {
  const auth = request.auth;
  if (auth.kind === 'apiKey') {
    if (!allowApiKey) throw forbidden('API keys cannot access this endpoint');
    return {
      organizationId: auth.organizationId,
      role: null,
      permissions: permissionsForScopes(auth.scopes),
      userId: null,
      apiKeyId: auth.apiKeyId,
      isSuperAdmin: false,
      source: 'API',
    };
  }
  const user = requireUser(request);
  const orgId = request.headers['x-organization-id'];
  if (typeof orgId !== 'string' || !UUID_RE.test(orgId)) {
    throw new AppError('ORGANIZATION_REQUIRED', 'Select an organization (X-Organization-Id header)');
  }
  const member = await request.server.deps.db.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId: orgId, userId: user.userId } },
    include: { user: { select: { status: true, platformRole: true } } },
  });
  if (!member) throw forbidden('You are not a member of this organization');
  if (member.user.status !== 'ACTIVE') throw unauthenticated('This account is disabled');
  return {
    organizationId: orgId,
    role: member.role,
    permissions: permissionsForRole(member.role),
    userId: user.userId,
    apiKeyId: null,
    isSuperAdmin: member.user.platformRole === 'SUPER_ADMIN',
    source: 'DASHBOARD',
  };
}

/** Platform administration. Checked against the database, not the (possibly stale) JWT claim. */
export async function requireSuperAdmin(request: FastifyRequest) {
  const user = requireUser(request);
  const row = await request.server.deps.db.user.findUnique({
    where: { id: user.userId },
    select: { platformRole: true, status: true },
  });
  if (!row || row.status !== 'ACTIVE' || row.platformRole !== 'SUPER_ADMIN') {
    throw forbidden('Platform administrator access required');
  }
  return user;
}

export async function isSuperAdmin(request: FastifyRequest): Promise<boolean> {
  if (request.auth.kind !== 'user') return false;
  const row = await request.server.deps.db.user.findUnique({
    where: { id: request.auth.userId },
    select: { platformRole: true, status: true },
  });
  return row?.platformRole === 'SUPER_ADMIN' && row.status === 'ACTIVE';
}
