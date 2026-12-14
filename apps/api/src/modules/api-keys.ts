import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { generateApiKey } from '@xy/authentication';
import { apiKeyDto, createApiKeyBody, createApiKeyResponse, idParams, okResponse } from '@xy/shared';
import { toApiKeyDto } from '../lib/dto';
import { notFound } from '../lib/errors';
import { requireTenant } from '../plugins/auth';
import { audit } from '../services/audit';

export const apiKeyRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const { db } = deps;
  const tags = ['api-keys'];

  app.get(
    '/api-keys',
    { schema: { tags, summary: 'API keys of the organization', response: { 200: z.object({ data: z.array(apiKeyDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'api_keys:read');
      const rows = await db.apiKey.findMany({
        where: { organizationId: t.organizationId },
        include: { createdBy: true },
        orderBy: [{ revokedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      });
      return { data: rows.map(toApiKeyDto) };
    },
  );

  app.post(
    '/api-keys',
    { schema: { tags, summary: 'Create an API key (secret returned once)', body: createApiKeyBody, response: { 200: createApiKeyResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'api_keys:manage');
      const { name, scopes, expiresInDays } = request.body;
      const generated = generateApiKey(deps.env.API_KEY_PEPPER);
      const key = await db.apiKey.create({
        data: {
          organizationId: t.organizationId,
          name,
          prefix: generated.prefix,
          keyHash: generated.hash,
          scopes: [...new Set(scopes)],
          createdById: t.userId,
          expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null,
        },
        include: { createdBy: true },
      });
      await audit(request, {
        organizationId: t.organizationId,
        action: 'api_key.created',
        targetType: 'api_key',
        targetId: key.id,
        metadata: { name, scopes, prefix: key.prefix },
      });
      return { apiKey: toApiKeyDto(key), secret: generated.secret };
    },
  );

  app.post(
    '/api-keys/:id/rotate',
    { schema: { tags, summary: 'Replace a key with a new secret (old one is revoked)', params: idParams, response: { 200: createApiKeyResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'api_keys:manage');
      const old = await db.apiKey.findFirst({ where: { id: request.params.id, organizationId: t.organizationId, revokedAt: null } });
      if (!old) throw notFound('API key');
      const generated = generateApiKey(deps.env.API_KEY_PEPPER);
      const key = await db.$transaction(async (tx) => {
        await tx.apiKey.update({ where: { id: old.id }, data: { revokedAt: new Date() } });
        return tx.apiKey.create({
          data: {
            organizationId: t.organizationId,
            name: old.name,
            prefix: generated.prefix,
            keyHash: generated.hash,
            scopes: old.scopes,
            createdById: t.userId,
            expiresAt: old.expiresAt,
          },
          include: { createdBy: true },
        });
      });
      await audit(request, {
        organizationId: t.organizationId,
        action: 'api_key.rotated',
        targetType: 'api_key',
        targetId: key.id,
        metadata: { previousKeyId: old.id, prefix: key.prefix },
      });
      return { apiKey: toApiKeyDto(key), secret: generated.secret };
    },
  );

  app.delete(
    '/api-keys/:id',
    { schema: { tags, summary: 'Revoke an API key', params: idParams, response: { 200: okResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'api_keys:manage');
      const res = await db.apiKey.updateMany({
        where: { id: request.params.id, organizationId: t.organizationId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (res.count === 0) throw notFound('API key');
      await audit(request, { organizationId: t.organizationId, action: 'api_key.revoked', targetType: 'api_key', targetId: request.params.id });
      return { ok: true as const };
    },
  );
};
