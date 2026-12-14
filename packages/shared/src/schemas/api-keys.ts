import { z } from 'zod';
import { API_KEY_SCOPES } from '../enums';
import { actorRef, isoDateTime } from './common';

export const API_KEY_PREFIX = 'xyai_sk_';

export const apiKeyDto = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Non-secret leading characters, e.g. "xyai_sk_AbC123", for recognition in lists and logs. */
  prefix: z.string(),
  scopes: z.array(z.enum(API_KEY_SCOPES)),
  createdAt: isoDateTime,
  lastUsedAt: isoDateTime.nullable(),
  expiresAt: isoDateTime.nullable(),
  revokedAt: isoDateTime.nullable(),
  createdBy: actorRef.nullable(),
});
export type ApiKeyDto = z.infer<typeof apiKeyDto>;

export const createApiKeyBody = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});
export type CreateApiKeyBody = z.input<typeof createApiKeyBody>;

export const createApiKeyResponse = z.object({
  apiKey: apiKeyDto,
  /** The full secret. Returned exactly once and never stored in plaintext. */
  secret: z.string(),
});
export type CreateApiKeyResponse = z.infer<typeof createApiKeyResponse>;
