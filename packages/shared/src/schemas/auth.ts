import { z } from 'zod';
import { ORG_ROLES, PLATFORM_ROLES } from '../enums';
import { isoDateTime } from './common';

export const emailSchema = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());

export const PASSWORD_MIN_LENGTH = 10;
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(128);

export const registerBody = z.object({
  name: z.string().trim().min(1).max(100),
  email: emailSchema,
  password: passwordSchema,
  /** Required unless an invitation token is supplied. */
  organizationName: z.string().trim().min(2).max(100).optional(),
  invitationToken: z.string().min(10).max(200).optional(),
});
export type RegisterBody = z.input<typeof registerBody>;

export const loginBody = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginBody = z.input<typeof loginBody>;

export const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});
export type ChangePasswordBody = z.input<typeof changePasswordBody>;

export const userDto = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  platformRole: z.enum(PLATFORM_ROLES),
  createdAt: isoDateTime,
});
export type UserDto = z.infer<typeof userDto>;

export const membershipDto = z.object({
  organizationId: z.uuid(),
  organizationName: z.string(),
  organizationSlug: z.string(),
  role: z.enum(ORG_ROLES),
});
export type MembershipDto = z.infer<typeof membershipDto>;

export const meResponse = z.object({
  user: userDto,
  memberships: z.array(membershipDto),
  activeOrganizationId: z.uuid().nullable(),
});
export type MeResponse = z.infer<typeof meResponse>;

export const sessionResponse = meResponse.extend({
  accessToken: z.string(),
  accessTokenExpiresAt: isoDateTime,
});
export type SessionResponse = z.infer<typeof sessionResponse>;
