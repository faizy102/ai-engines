import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { randomToken, sha256Hex } from '@xy/authentication';
import { canAssignRole, canRemoveMember } from '@xy/permissions';
import { modelUsability, visibleTo } from '@xy/platform';
import {
  acceptInvitationBody,
  auditLogDto,
  createInvitationBody,
  createInvitationResponse,
  createOrganizationBody,
  idParams,
  invitationDto,
  invitationLookupResponse,
  memberDto,
  membershipDto,
  meResponse,
  okResponse,
  organizationDto,
  paginated,
  paginationQuery,
  switchOrganizationBody,
  updateMemberBody,
  updateOrganizationBody,
} from '@xy/shared';
import { toAuditLogDto, toInvitationDto, toMemberDto, toOrganizationDto } from '../lib/dto';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { decodeCursor, pageOf } from '../lib/pagination';
import { requireTenant, requireUser } from '../plugins/auth';
import { audit } from '../services/audit';
import { uniqueOrgSlug } from '../services/organizations';
import { buildMe } from '../services/session';

const INVITATION_TTL_DAYS = 7;

export const organizationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.deps;
  const tags = ['organizations'];

  async function orgDto(organizationId: string, role: Parameters<typeof toOrganizationDto>[1]) {
    const org = await db.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const count = await db.organizationMember.count({ where: { organizationId } });
    return toOrganizationDto(org, role, count);
  }

  app.get(
    '/organizations',
    { schema: { tags, summary: 'Organizations the user belongs to', response: { 200: z.object({ data: z.array(membershipDto) }) } } },
    async (request) => {
      const auth = requireUser(request);
      const user = await db.user.findUniqueOrThrow({ where: { id: auth.userId } });
      const me = await buildMe(app.deps, user);
      return { data: me.memberships };
    },
  );

  app.post(
    '/organizations',
    { schema: { tags, summary: 'Create an organization (caller becomes owner)', body: createOrganizationBody, response: { 200: organizationDto } } },
    async (request) => {
      const auth = requireUser(request);
      const org = await db.$transaction(async (tx) => {
        const created = await tx.organization.create({
          data: { name: request.body.name, slug: await uniqueOrgSlug(tx, request.body.name) },
        });
        await tx.organizationMember.create({ data: { organizationId: created.id, userId: auth.userId, role: 'OWNER' } });
        await tx.user.update({ where: { id: auth.userId }, data: { lastActiveOrganizationId: created.id } });
        return created;
      });
      await audit(request, { organizationId: org.id, action: 'organization.created', targetType: 'organization', targetId: org.id });
      return toOrganizationDto(org, 'OWNER', 1);
    },
  );

  app.post(
    '/organizations/switch',
    { schema: { tags, summary: 'Remember the active organization', body: switchOrganizationBody, response: { 200: okResponse } } },
    async (request) => {
      const auth = requireUser(request);
      const member = await db.organizationMember.findUnique({
        where: { organizationId_userId: { organizationId: request.body.organizationId, userId: auth.userId } },
      });
      if (!member) throw forbidden('You are not a member of this organization');
      await db.user.update({ where: { id: auth.userId }, data: { lastActiveOrganizationId: member.organizationId } });
      return { ok: true as const };
    },
  );

  app.get(
    '/organizations/current',
    { schema: { tags, summary: 'Active organization and settings', response: { 200: organizationDto } } },
    async (request) => {
      const t = await requireTenant(request, 'org:read');
      return orgDto(t.organizationId, t.role!);
    },
  );

  app.patch(
    '/organizations/current',
    { schema: { tags, summary: 'Update organization settings', body: updateOrganizationBody, response: { 200: organizationDto } } },
    async (request) => {
      const t = await requireTenant(request, 'org:update');
      const body = request.body;
      if (body.defaultModelId) {
        const org = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
        const model = await db.aiModel.findFirst({
          where: { id: body.defaultModelId, ...visibleTo(t.organizationId) },
          include: { provider: true },
        });
        if (!model) throw badRequest('Default model not found');
        const allowExternal = body.allowExternalProviders ?? org.allowExternalProviders;
        const u = modelUsability(model, { allowExternalProviders: allowExternal }, 'chat');
        if (!u.usable) throw badRequest(`That model cannot be the default: ${u.reason}`);
      }
      const before = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
      await db.organization.update({ where: { id: t.organizationId }, data: body });
      if (body.allowExternalProviders !== undefined && body.allowExternalProviders !== before.allowExternalProviders) {
        await audit(request, {
          organizationId: t.organizationId,
          action: body.allowExternalProviders ? 'organization.external_providers_enabled' : 'organization.external_providers_disabled',
          targetType: 'organization',
          targetId: t.organizationId,
        });
      }
      await audit(request, {
        organizationId: t.organizationId,
        action: 'organization.updated',
        targetType: 'organization',
        targetId: t.organizationId,
        metadata: { fields: Object.keys(body) },
      });
      return orgDto(t.organizationId, t.role!);
    },
  );

  // ---------------- Members ----------------

  app.get(
    '/members',
    { schema: { tags, summary: 'Organization members', response: { 200: z.object({ data: z.array(memberDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'members:read');
      const rows = await db.organizationMember.findMany({
        where: { organizationId: t.organizationId },
        include: { user: true },
        orderBy: { createdAt: 'asc' },
      });
      return { data: rows.map((m) => toMemberDto(m, t.userId)) };
    },
  );

  async function loadMember(organizationId: string, id: string) {
    const m = await db.organizationMember.findFirst({ where: { id, organizationId }, include: { user: true } });
    if (!m) throw notFound('Member');
    return m;
  }

  async function assertNotLastOwner(organizationId: string, memberRole: string) {
    if (memberRole !== 'OWNER') return;
    const owners = await db.organizationMember.count({ where: { organizationId, role: 'OWNER' } });
    if (owners <= 1) throw badRequest('An organization must keep at least one owner');
  }

  app.patch(
    '/members/:id',
    { schema: { tags, summary: 'Change a member role', params: idParams, body: updateMemberBody, response: { 200: memberDto } } },
    async (request) => {
      const t = await requireTenant(request, 'members:manage');
      const member = await loadMember(t.organizationId, request.params.id);
      const target = request.body.role;
      if (!canAssignRole(t.role!, member.role, target)) throw forbidden('You cannot assign this role');
      if (member.role === 'OWNER' && target !== 'OWNER') await assertNotLastOwner(t.organizationId, member.role);
      const updated = await db.organizationMember.update({ where: { id: member.id }, data: { role: target }, include: { user: true } });
      await audit(request, {
        organizationId: t.organizationId,
        action: 'member.role_changed',
        targetType: 'user',
        targetId: member.userId,
        metadata: { from: member.role, to: target },
      });
      return toMemberDto(updated, t.userId);
    },
  );

  app.delete(
    '/members/:id',
    { schema: { tags, summary: 'Remove a member (or leave)', params: idParams, response: { 200: okResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'org:read');
      const member = await loadMember(t.organizationId, request.params.id);
      const self = member.userId === t.userId;
      if (!self && !canRemoveMember(t.role!, member.role)) throw forbidden('You cannot remove this member');
      await assertNotLastOwner(t.organizationId, member.role);
      await db.organizationMember.delete({ where: { id: member.id } });
      await audit(request, {
        organizationId: t.organizationId,
        action: self ? 'member.left' : 'member.removed',
        targetType: 'user',
        targetId: member.userId,
      });
      return { ok: true as const };
    },
  );

  // ---------------- Invitations ----------------

  app.get(
    '/invitations',
    { schema: { tags, summary: 'Pending invitations', response: { 200: z.object({ data: z.array(invitationDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'members:manage');
      const rows = await db.invitation.findMany({
        where: { organizationId: t.organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        include: { invitedBy: true },
        orderBy: { createdAt: 'desc' },
      });
      return { data: rows.map(toInvitationDto) };
    },
  );

  app.post(
    '/invitations',
    { schema: { tags, summary: 'Invite someone by email', body: createInvitationBody, response: { 200: createInvitationResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'members:manage');
      const { email, role } = request.body;
      if (!canAssignRole(t.role!, null, role)) throw forbidden('You cannot invite with this role');
      const existingUser = await db.user.findUnique({ where: { email } });
      if (existingUser) {
        const already = await db.organizationMember.findUnique({
          where: { organizationId_userId: { organizationId: t.organizationId, userId: existingUser.id } },
        });
        if (already) throw conflict('This person is already a member');
      }
      const token = randomToken(24);
      const invitation = await db.$transaction(async (tx) => {
        await tx.invitation.updateMany({
          where: { organizationId: t.organizationId, email, acceptedAt: null, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return tx.invitation.create({
          data: {
            organizationId: t.organizationId,
            email,
            role,
            tokenHash: sha256Hex(token),
            invitedById: t.userId,
            expiresAt: new Date(Date.now() + INVITATION_TTL_DAYS * 86_400_000),
          },
          include: { invitedBy: true },
        });
      });
      await audit(request, {
        organizationId: t.organizationId,
        action: 'invitation.created',
        targetType: 'invitation',
        targetId: invitation.id,
        metadata: { email, role },
      });
      return { invitation: toInvitationDto(invitation), token };
    },
  );

  app.delete(
    '/invitations/:id',
    { schema: { tags, summary: 'Revoke an invitation', params: idParams, response: { 200: okResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'members:manage');
      const res = await db.invitation.updateMany({
        where: { id: request.params.id, organizationId: t.organizationId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (res.count === 0) throw notFound('Invitation');
      await audit(request, { organizationId: t.organizationId, action: 'invitation.revoked', targetType: 'invitation', targetId: request.params.id });
      return { ok: true as const };
    },
  );

  async function findValidInvitation(token: string) {
    const inv = await db.invitation.findUnique({ where: { tokenHash: sha256Hex(token) }, include: { organization: true } });
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < new Date()) throw notFound('Invitation');
    return inv;
  }

  app.get(
    '/invitations/lookup',
    {
      config: { rateLimit: { max: app.deps.env.RATE_LIMIT_AUTH_PER_MINUTE * 3, timeWindow: '1 minute' } },
      schema: {
        tags,
        summary: 'Public invitation details for the accept page',
        querystring: z.object({ token: z.string().min(10).max(200) }),
        response: { 200: invitationLookupResponse },
      },
    },
    async (request) => {
      const inv = await findValidInvitation(request.query.token);
      return { organizationName: inv.organization.name, email: inv.email, role: inv.role, expiresAt: inv.expiresAt.toISOString() };
    },
  );

  app.post(
    '/invitations/accept',
    { schema: { tags, summary: 'Accept an invitation as the signed-in user', body: acceptInvitationBody, response: { 200: meResponse } } },
    async (request) => {
      const auth = requireUser(request);
      const inv = await findValidInvitation(request.body.token);
      const user = await db.user.findUniqueOrThrow({ where: { id: auth.userId } });
      if (user.email !== inv.email) throw forbidden('This invitation was sent to a different email address');
      await db.$transaction(async (tx) => {
        await tx.organizationMember.upsert({
          where: { organizationId_userId: { organizationId: inv.organizationId, userId: user.id } },
          update: {},
          create: { organizationId: inv.organizationId, userId: user.id, role: inv.role },
        });
        await tx.invitation.update({ where: { id: inv.id }, data: { acceptedAt: new Date() } });
        await tx.user.update({ where: { id: user.id }, data: { lastActiveOrganizationId: inv.organizationId } });
      });
      await audit(request, { organizationId: inv.organizationId, action: 'member.joined_by_invitation', targetType: 'user', targetId: user.id });
      return buildMe(app.deps, await db.user.findUniqueOrThrow({ where: { id: user.id } }));
    },
  );

  // ---------------- Audit log ----------------

  app.get(
    '/audit-logs',
    { schema: { tags, summary: 'Organization audit log', querystring: paginationQuery, response: { 200: paginated(auditLogDto) } } },
    async (request) => {
      const t = await requireTenant(request, 'audit:read');
      const cursor = decodeCursor<{ id: string }>(request.query.cursor);
      const rows = await db.auditLog.findMany({
        where: { organizationId: t.organizationId, ...(cursor ? { id: { lt: cursor.id } } : {}) },
        include: { actorUser: true, actorApiKey: true },
        orderBy: { id: 'desc' },
        take: request.query.limit + 1,
      });
      const page = pageOf(rows, request.query.limit, (r) => ({ id: r.id }));
      return { data: page.data.map(toAuditLogDto), nextCursor: page.nextCursor };
    },
  );

};
