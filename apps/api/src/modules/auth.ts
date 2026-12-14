import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { getDummyPasswordHash, hashPassword, sha256Hex, verifyPassword } from '@xy/authentication';
import {
  changePasswordBody,
  loginBody,
  meResponse,
  okResponse,
  registerBody,
  sessionResponse,
} from '@xy/shared';
import { AppError, badRequest, conflict, forbidden } from '../lib/errors';
import { requireUser } from '../plugins/auth';
import { audit } from '../services/audit';
import { uniqueOrgSlug } from '../services/organizations';
import { buildMe, clearRefreshCookie, issueSession, REFRESH_COOKIE, revokeFamilies } from '../services/session';

const CSRF_HEADER = 'x-requested-with';
const CSRF_VALUE = 'xy-web';

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const authRateLimit = {
    rateLimit: {
      max: deps.env.RATE_LIMIT_AUTH_PER_MINUTE,
      timeWindow: '1 minute',
      keyGenerator: (req: { ip: string }) => `auth:${req.ip}`,
    },
  };

  /** Cookie-authenticated endpoints require a custom header that cross-site forms cannot set. */
  const assertCsrfHeader = (headers: Record<string, unknown>) => {
    if (headers[CSRF_HEADER] !== CSRF_VALUE) throw forbidden(`Missing ${CSRF_HEADER} header`);
  };

  app.post(
    '/register',
    {
      config: authRateLimit,
      schema: { tags: ['auth'], summary: 'Create an account', body: registerBody, response: { 200: sessionResponse } },
    },
    async (request, reply) => {
      const body = request.body;
      if (!deps.env.ALLOW_SIGNUP && !body.invitationToken) {
        throw new AppError('SIGNUP_DISABLED', 'Self-service sign-up is disabled. Ask an administrator for an invitation.');
      }
      if (await deps.db.user.findUnique({ where: { email: body.email } })) {
        throw conflict('An account with this email already exists');
      }
      const invitation = body.invitationToken
        ? await deps.db.invitation.findUnique({ where: { tokenHash: sha256Hex(body.invitationToken) } })
        : null;
      if (body.invitationToken) {
        if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt < new Date()) {
          throw badRequest('This invitation is invalid or has expired');
        }
        if (invitation.email !== body.email) throw badRequest('This invitation was sent to a different email address');
      }

      const passwordHash = await hashPassword(body.password);
      const user = await deps.db.$transaction(async (tx) => {
        const created = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash } });
        let orgId: string;
        if (invitation) {
          await tx.organizationMember.create({
            data: { organizationId: invitation.organizationId, userId: created.id, role: invitation.role },
          });
          await tx.invitation.update({ where: { id: invitation.id }, data: { acceptedAt: new Date() } });
          orgId = invitation.organizationId;
        } else {
          const name = body.organizationName ?? `${body.name}'s Organization`;
          const org = await tx.organization.create({ data: { name, slug: await uniqueOrgSlug(tx, name) } });
          await tx.organizationMember.create({ data: { organizationId: org.id, userId: created.id, role: 'OWNER' } });
          orgId = org.id;
        }
        return tx.user.update({ where: { id: created.id }, data: { lastActiveOrganizationId: orgId, lastLoginAt: new Date() } });
      });

      await audit(request, {
        organizationId: user.lastActiveOrganizationId,
        action: invitation ? 'member.joined_by_invitation' : 'auth.registered',
        targetType: 'user',
        targetId: user.id,
        actorUserId: user.id,
      });
      return issueSession(deps, request, reply, user);
    },
  );

  app.post(
    '/login',
    {
      config: authRateLimit,
      schema: { tags: ['auth'], summary: 'Sign in', body: loginBody, response: { 200: sessionResponse } },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const user = await deps.db.user.findUnique({ where: { email } });
      // Hash something either way so response time does not reveal whether the email exists.
      const ok = await verifyPassword(user?.passwordHash ?? (await getDummyPasswordHash()), password);
      if (!user || !ok || user.status !== 'ACTIVE') {
        await audit(request, { action: 'auth.login_failed', metadata: { email }, actorUserId: user?.id ?? null });
        throw new AppError('INVALID_CREDENTIALS', 'Incorrect email or password');
      }
      const updated = await deps.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await audit(request, { action: 'auth.login', targetType: 'user', targetId: user.id, actorUserId: user.id });
      return issueSession(deps, request, reply, updated);
    },
  );

  app.post(
    '/refresh',
    {
      config: authRateLimit,
      schema: { tags: ['auth'], summary: 'Rotate the refresh cookie and get a new access token', response: { 200: sessionResponse } },
    },
    async (request, reply) => {
      assertCsrfHeader(request.headers);
      const raw = request.cookies[REFRESH_COOKIE];
      if (!raw) throw new AppError('UNAUTHENTICATED', 'No session');
      const row = await deps.db.refreshToken.findUnique({ where: { tokenHash: sha256Hex(raw) }, include: { user: true } });
      const now = new Date();
      if (!row || row.revokedAt || row.expiresAt <= now) {
        clearRefreshCookie(deps, reply);
        throw new AppError('UNAUTHENTICATED', 'Session expired');
      }
      if (row.rotatedAt) {
        // A rotated token was presented again. Within a short grace window this is a benign race
        // between browser tabs; beyond it, treat it as theft and revoke the whole family.
        if (now.getTime() - row.rotatedAt.getTime() > 10_000) {
          await revokeFamilies(deps, [row.familyId]);
          await audit(request, {
            action: 'auth.refresh_token_reuse_detected',
            targetType: 'user',
            targetId: row.userId,
            actorUserId: row.userId,
          });
          clearRefreshCookie(deps, reply);
        }
        throw new AppError('UNAUTHENTICATED', 'Session expired');
      }
      if (row.user.status !== 'ACTIVE') {
        await revokeFamilies(deps, [row.familyId]);
        clearRefreshCookie(deps, reply);
        throw new AppError('UNAUTHENTICATED', 'This account is disabled');
      }
      const claimed = await deps.db.refreshToken.updateMany({
        where: { id: row.id, rotatedAt: null, revokedAt: null },
        data: { rotatedAt: now },
      });
      if (claimed.count !== 1) throw new AppError('UNAUTHENTICATED', 'Session expired');
      return issueSession(deps, request, reply, row.user, row.familyId);
    },
  );

  app.post(
    '/logout',
    { schema: { tags: ['auth'], summary: 'Sign out (revokes this session)', response: { 200: okResponse } } },
    async (request, reply) => {
      assertCsrfHeader(request.headers);
      const raw = request.cookies[REFRESH_COOKIE];
      if (raw) {
        const row = await deps.db.refreshToken.findUnique({ where: { tokenHash: sha256Hex(raw) } });
        if (row) {
          await revokeFamilies(deps, [row.familyId]);
          await audit(request, { action: 'auth.logout', actorUserId: row.userId, targetType: 'user', targetId: row.userId });
        }
      } else if (request.auth.kind === 'user') {
        await revokeFamilies(deps, [request.auth.familyId]);
      }
      clearRefreshCookie(deps, reply);
      return { ok: true as const };
    },
  );

  app.get(
    '/me',
    { schema: { tags: ['auth'], summary: 'Current user and memberships', response: { 200: meResponse } } },
    async (request) => {
      const auth = requireUser(request);
      const user = await deps.db.user.findUnique({ where: { id: auth.userId } });
      if (!user || user.status !== 'ACTIVE') throw new AppError('UNAUTHENTICATED', 'Account not available');
      return buildMe(deps, user);
    },
  );

  app.post(
    '/change-password',
    {
      config: authRateLimit,
      schema: { tags: ['auth'], summary: 'Change password (signs out other sessions)', body: changePasswordBody, response: { 200: okResponse } },
    },
    async (request) => {
      const auth = requireUser(request);
      const user = await deps.db.user.findUniqueOrThrow({ where: { id: auth.userId } });
      if (!(await verifyPassword(user.passwordHash, request.body.currentPassword))) {
        throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect');
      }
      await deps.db.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(request.body.newPassword), passwordChangedAt: new Date() },
      });
      const families = await deps.db.refreshToken.findMany({
        where: { userId: user.id, revokedAt: null, NOT: { familyId: auth.familyId } },
        distinct: ['familyId'],
        select: { familyId: true },
      });
      await revokeFamilies(deps, families.map((f) => f.familyId));
      await audit(request, { action: 'auth.password_changed', targetType: 'user', targetId: user.id });
      return { ok: true as const };
    },
  );
};
