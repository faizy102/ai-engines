import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomToken, sha256Hex, signAccessToken } from '@xy/authentication';
import type { User } from '@xy/database';
import type { MeResponse, SessionResponse } from '@xy/shared';
import type { AppDeps } from '../deps';
import { toUserDto } from '../lib/dto';
import { jwtConfig, REVOKED_FAMILY_PREFIX } from '../plugins/auth';

export const REFRESH_COOKIE = 'xy_rt';
const COOKIE_PATH = '/v1/auth';

export function cookieOptions(deps: AppDeps) {
  return {
    httpOnly: true,
    secure: deps.env.COOKIE_SECURE,
    sameSite: 'strict' as const,
    path: COOKIE_PATH,
    maxAge: deps.env.REFRESH_TOKEN_TTL_DAYS * 86_400,
  };
}

export function clearRefreshCookie(deps: AppDeps, reply: FastifyReply): void {
  reply.clearCookie(REFRESH_COOKIE, { ...cookieOptions(deps), maxAge: undefined });
}

export async function buildMe(deps: AppDeps, user: User): Promise<MeResponse> {
  const memberships = await deps.db.organizationMember.findMany({
    where: { userId: user.id },
    include: { organization: { select: { id: true, name: true, slug: true } } },
    orderBy: { createdAt: 'asc' },
  });
  const ids = new Set(memberships.map((m) => m.organizationId));
  const active =
    user.lastActiveOrganizationId && ids.has(user.lastActiveOrganizationId)
      ? user.lastActiveOrganizationId
      : (memberships[0]?.organizationId ?? null);
  return {
    user: toUserDto(user),
    memberships: memberships.map((m) => ({
      organizationId: m.organizationId,
      organizationName: m.organization.name,
      organizationSlug: m.organization.slug,
      role: m.role,
    })),
    activeOrganizationId: active,
  };
}

/**
 * Issues an access token plus a new refresh token in `familyId` (a new family on login).
 * The refresh token is stored only as a SHA-256 hash.
 */
export async function issueSession(
  deps: AppDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  user: User,
  familyId: string = randomUUID(),
): Promise<SessionResponse> {
  const refresh = randomToken(32);
  await deps.db.refreshToken.create({
    data: {
      userId: user.id,
      familyId,
      tokenHash: sha256Hex(refresh),
      expiresAt: new Date(Date.now() + deps.env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
      userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
      ipAddress: request.ip?.slice(0, 64) ?? null,
    },
  });
  const { token, expiresAt } = await signAccessToken(
    { sub: user.id, sid: familyId, role: user.platformRole },
    jwtConfig(deps),
  );
  reply.setCookie(REFRESH_COOKIE, refresh, cookieOptions(deps));
  const me = await buildMe(deps, user);
  return { ...me, accessToken: token, accessTokenExpiresAt: expiresAt.toISOString() };
}

/** Revoke refresh-token families and block their outstanding access tokens immediately. */
export async function revokeFamilies(deps: AppDeps, familyIds: string[]): Promise<void> {
  if (familyIds.length === 0) return;
  await deps.db.refreshToken.updateMany({
    where: { familyId: { in: familyIds }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const pipeline = deps.redis.pipeline();
  for (const id of familyIds) pipeline.set(REVOKED_FAMILY_PREFIX + id, '1', 'EX', deps.env.ACCESS_TOKEN_TTL_SECONDS + 60);
  await pipeline.exec();
}
