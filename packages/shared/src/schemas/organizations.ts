import { z } from 'zod';
import { ORG_ROLES } from '../enums';
import { actorRef, isoDateTime } from './common';
import { emailSchema } from './auth';

export const organizationSettingsDto = z.object({
  /** When false (default), requests never leave self-hosted providers. */
  allowExternalProviders: z.boolean(),
  defaultModelId: z.uuid().nullable(),
  /** Conversations older than this are purged by the worker. null keeps them indefinitely. */
  conversationRetentionDays: z.number().int().nullable(),
});
export type OrganizationSettingsDto = z.infer<typeof organizationSettingsDto>;

export const organizationDto = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  createdAt: isoDateTime,
  settings: organizationSettingsDto,
  role: z.enum(ORG_ROLES),
  memberCount: z.number().int(),
});
export type OrganizationDto = z.infer<typeof organizationDto>;

export const createOrganizationBody = z.object({
  name: z.string().trim().min(2).max(100),
});
export type CreateOrganizationBody = z.input<typeof createOrganizationBody>;

export const updateOrganizationBody = z
  .object({
    name: z.string().trim().min(2).max(100),
    allowExternalProviders: z.boolean(),
    defaultModelId: z.uuid().nullable(),
    /** Conversations with no activity (last message) for longer than this are purged by the worker. Null keeps them forever. */
    conversationRetentionDays: z.number().int().min(1).max(3650).nullable(),
  })
  .partial();
export type UpdateOrganizationBody = z.input<typeof updateOrganizationBody>;

export const switchOrganizationBody = z.object({ organizationId: z.uuid() });

export const memberDto = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ORG_ROLES),
  createdAt: isoDateTime,
  isCurrentUser: z.boolean(),
});
export type MemberDto = z.infer<typeof memberDto>;

export const updateMemberBody = z.object({ role: z.enum(ORG_ROLES) });
export type UpdateMemberBody = z.input<typeof updateMemberBody>;

export const invitationDto = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(ORG_ROLES),
  createdAt: isoDateTime,
  expiresAt: isoDateTime,
  invitedBy: actorRef.nullable(),
});
export type InvitationDto = z.infer<typeof invitationDto>;

export const createInvitationBody = z.object({
  email: emailSchema,
  role: z.enum(ORG_ROLES).exclude(['OWNER']),
});
export type CreateInvitationBody = z.input<typeof createInvitationBody>;

export const createInvitationResponse = z.object({
  invitation: invitationDto,
  /** Shown once. The web app builds the accept link as /invite/{token}. */
  token: z.string(),
});
export type CreateInvitationResponse = z.infer<typeof createInvitationResponse>;

export const invitationLookupResponse = z.object({
  organizationName: z.string(),
  email: z.string(),
  role: z.enum(ORG_ROLES),
  expiresAt: isoDateTime,
});
export type InvitationLookupResponse = z.infer<typeof invitationLookupResponse>;

export const acceptInvitationBody = z.object({ token: z.string().min(10).max(200) });

export const auditLogDto = z.object({
  id: z.uuid(),
  action: z.string(),
  actorType: z.enum(['USER', 'API_KEY', 'SYSTEM']),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  ipAddress: z.string().nullable(),
  createdAt: isoDateTime,
});
export type AuditLogDto = z.infer<typeof auditLogDto>;
