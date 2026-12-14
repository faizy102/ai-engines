import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { assertSafePublicUrl, InferenceError, UnsafeUrlError } from '@xy/ai-core';
import { matchesAllowlist, OllamaAdmin } from '@xy/ai-providers';
import { encryptSecret, secretHint } from '@xy/authentication';
import type { AiProvider, Prisma } from '@xy/database';
import { roleCan } from '@xy/permissions';
import {
  adapterForProvider,
  modelUsability,
  providerConfigFromRecord,
  syncProviderModels,
  uniqueAlias,
  visibleTo,
} from '@xy/platform';
import {
  aiModelDto,
  createProviderBody,
  idParams,
  listAiModelsQuery,
  okResponse,
  ollamaModelBody,
  ollamaPullBody,
  ollamaPullJobDto,
  ollamaStatusDto,
  PROVIDER_PRESETS,
  providerDto,
  syncModelsResponse,
  testProviderResponse,
  updateAiModelBody,
  updateProviderBody,
  type OllamaPullJobDto,
} from '@xy/shared';
import type { Job } from 'bullmq';
import type { OllamaPullJob, OllamaPullProgressData } from '@xy/platform';
import { toAiModelDto, toProviderDto } from '../lib/dto';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { isSuperAdmin, requireSuperAdmin, requireTenant, type TenantContext } from '../plugins/auth';
import { audit } from '../services/audit';

export const providerRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const { db } = deps;
  const tags = ['ai-providers'];
  const runtime = () => ({
    keyring: deps.keyring,
    allowPrivateProviderUrls: deps.env.ALLOW_PRIVATE_PROVIDER_URLS,
    hostConcurrency: deps.env.HOST_INFERENCE_CONCURRENCY,
  });
  const syncOptions = () => ({
    defaultContextWindow: deps.env.DEFAULT_CONTEXT_WINDOW,
    defaultMaxOutputTokens: deps.env.DEFAULT_MAX_OUTPUT_TOKENS,
  });

  function canManageProvider(p: Pick<AiProvider, 'organizationId'>, t: TenantContext, superAdmin: boolean) {
    if (p.organizationId === null) return superAdmin;
    return p.organizationId === t.organizationId && t.permissions.has('providers:manage');
  }

  /** Load a provider visible to the tenant and require manage rights on it. */
  async function loadManageable(request: FastifyRequest, id: string) {
    const t = await requireTenant(request, 'providers:read');
    const p = await db.aiProvider.findFirst({ where: { id, ...visibleTo(t.organizationId) } });
    if (!p) throw notFound('Provider');
    if (!canManageProvider(p, t, await isSuperAdmin(request))) throw forbidden();
    return { t, provider: p };
  }

  function validateBaseUrl(url: string, platform: boolean) {
    if (platform || deps.env.ALLOW_PRIVATE_PROVIDER_URLS) return;
    try {
      assertSafePublicUrl(url);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw badRequest(`Base URL rejected: ${err.message}`);
      throw err;
    }
  }

  const withCount = { _count: { select: { models: true } } } as const;

  app.get(
    '/ai-providers',
    { schema: { tags, summary: 'Providers visible to the organization', response: { 200: z.object({ data: z.array(providerDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'providers:read');
      const superAdmin = await isSuperAdmin(request);
      const rows = await db.aiProvider.findMany({
        where: visibleTo(t.organizationId),
        include: withCount,
        orderBy: [{ organizationId: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
      });
      return { data: rows.map((p) => toProviderDto(p, canManageProvider(p, t, superAdmin))) };
    },
  );

  app.post(
    '/ai-providers',
    { schema: { tags, summary: 'Add a provider', body: createProviderBody, response: { 200: providerDto } } },
    async (request) => {
      const t = await requireTenant(request, 'providers:read');
      const body = request.body;
      const platform = body.scope === 'PLATFORM';
      if (platform) await requireSuperAdmin(request);
      else if (!t.permissions.has('providers:manage')) throw forbidden();
      const preset = PROVIDER_PRESETS[body.type];
      validateBaseUrl(body.baseUrl, platform);
      if (preset.requiresApiKey && !body.apiKey) throw badRequest(`${preset.label} requires an API key`);
      const isSelfHosted = preset.selfHostedConfigurable ? (body.isSelfHosted ?? preset.selfHostedByDefault) : preset.selfHostedByDefault;
      // Only platform providers running on this host share the host CPU pool.
      const usesHostPool = platform ? (body.usesHostPool ?? (body.type === 'OLLAMA' && isSelfHosted)) : false;

      const created = await db.aiProvider.create({
        data: {
          organizationId: platform ? null : t.organizationId,
          name: body.name,
          type: body.type,
          baseUrl: body.baseUrl.replace(/\/+$/, ''),
          encryptedApiKey: body.apiKey ? encryptSecret(body.apiKey, deps.keyring) : null,
          apiKeyHint: body.apiKey ? secretHint(body.apiKey) : null,
          encryptedHeaders: body.headers && Object.keys(body.headers).length ? encryptSecret(JSON.stringify(body.headers), deps.keyring) : null,
          isEnabled: body.isEnabled,
          isSelfHosted,
          usesHostPool,
          timeoutMs: body.timeoutMs,
          maxConcurrency: body.maxConcurrency,
        },
        include: withCount,
      });
      await audit(request, {
        organizationId: platform ? null : t.organizationId,
        action: 'provider.created',
        targetType: 'ai_provider',
        targetId: created.id,
        metadata: { type: created.type, scope: body.scope, name: created.name },
      });
      return toProviderDto(created, true);
    },
  );

  app.patch(
    '/ai-providers/:id',
    { schema: { tags, summary: 'Update a provider', params: idParams, body: updateProviderBody, response: { 200: providerDto } } },
    async (request) => {
      const { t, provider } = await loadManageable(request, request.params.id);
      const body = request.body;
      const platform = provider.organizationId === null;
      const preset = PROVIDER_PRESETS[provider.type];
      const data: Prisma.AiProviderUncheckedUpdateInput = {};
      if (body.name !== undefined) data.name = body.name;
      if (body.baseUrl !== undefined) {
        validateBaseUrl(body.baseUrl, platform);
        data.baseUrl = body.baseUrl.replace(/\/+$/, '');
      }
      if (body.apiKey !== undefined) {
        if (body.apiKey === null && preset.requiresApiKey) throw badRequest(`${preset.label} requires an API key`);
        data.encryptedApiKey = body.apiKey ? encryptSecret(body.apiKey, deps.keyring) : null;
        data.apiKeyHint = body.apiKey ? secretHint(body.apiKey) : null;
      }
      if (body.headers !== undefined) {
        data.encryptedHeaders = Object.keys(body.headers).length ? encryptSecret(JSON.stringify(body.headers), deps.keyring) : null;
      }
      if (body.isEnabled !== undefined) data.isEnabled = body.isEnabled;
      if (body.isSelfHosted !== undefined) {
        if (!preset.selfHostedConfigurable && body.isSelfHosted !== preset.selfHostedByDefault) {
          throw badRequest(`The self-hosted flag cannot be changed for ${preset.label}`);
        }
        data.isSelfHosted = body.isSelfHosted;
      }
      if (body.usesHostPool !== undefined) {
        if (!platform && body.usesHostPool) throw badRequest('Only platform providers can use the host inference pool');
        data.usesHostPool = body.usesHostPool;
      }
      if (body.timeoutMs !== undefined) data.timeoutMs = body.timeoutMs;
      if (body.maxConcurrency !== undefined) data.maxConcurrency = body.maxConcurrency;
      for (const key of ['defaultModelId', 'fallbackModelId'] as const) {
        const value = body[key];
        if (value === undefined) continue;
        if (value !== null) {
          const m = await db.aiModel.findFirst({ where: { id: value, ...visibleTo(t.organizationId) } });
          if (!m) throw badRequest(`${key} refers to an unknown model`);
          if (key === 'defaultModelId' && m.providerId !== provider.id) throw badRequest('The default model must belong to this provider');
          if (platform && m.organizationId !== null) throw badRequest('Platform providers can only reference platform models');
        }
        data[key] = value;
      }
      const updated = await db.aiProvider.update({ where: { id: provider.id }, data, include: withCount });
      await audit(request, {
        organizationId: provider.organizationId,
        action: 'provider.updated',
        targetType: 'ai_provider',
        targetId: provider.id,
        metadata: { fields: Object.keys(body) },
      });
      return toProviderDto(updated, true);
    },
  );

  app.delete(
    '/ai-providers/:id',
    { schema: { tags, summary: 'Delete a provider and its models', params: idParams, response: { 200: okResponse } } },
    async (request) => {
      const { provider } = await loadManageable(request, request.params.id);
      await db.aiProvider.delete({ where: { id: provider.id } });
      await audit(request, {
        organizationId: provider.organizationId,
        action: 'provider.deleted',
        targetType: 'ai_provider',
        targetId: provider.id,
        metadata: { name: provider.name },
      });
      return { ok: true as const };
    },
  );

  app.post(
    '/ai-providers/:id/test',
    { schema: { tags, summary: 'Test connectivity and credentials', params: idParams, response: { 200: testProviderResponse } } },
    async (request) => {
      const { provider } = await loadManageable(request, request.params.id);
      const adapter = adapterForProvider(provider, runtime());
      const start = Date.now();
      try {
        const res = await adapter.testConnection(AbortSignal.timeout(15_000));
        await db.aiProvider.update({
          where: { id: provider.id },
          data: { healthStatus: 'HEALTHY', lastHealthCheckAt: new Date(), lastHealthError: null },
        });
        await deps.health.reportSuccess(provider.id);
        return { ok: true, latencyMs: res.latencyMs, message: res.message, version: res.version, modelsDiscovered: null };
      } catch (err) {
        const message = err instanceof InferenceError ? err.message : (err as Error).message;
        await db.aiProvider.update({
          where: { id: provider.id },
          data: { healthStatus: 'DOWN', lastHealthCheckAt: new Date(), lastHealthError: message.slice(0, 500) },
        });
        return { ok: false, latencyMs: Date.now() - start, message, version: null, modelsDiscovered: null };
      }
    },
  );

  app.post(
    '/ai-providers/:id/sync-models',
    { schema: { tags, summary: 'Discover models from the provider', params: idParams, response: { 200: syncModelsResponse } } },
    async (request) => {
      const { provider } = await loadManageable(request, request.params.id);
      const result = await syncProviderModels(db, provider, adapterForProvider(provider, runtime()), syncOptions(), AbortSignal.timeout(60_000));
      await audit(request, {
        organizationId: provider.organizationId,
        action: 'provider.models_synced',
        targetType: 'ai_provider',
        targetId: provider.id,
        metadata: { ...result },
      });
      return result;
    },
  );

  // ---------------- Ollama administration (super admins, platform Ollama only) ----------------

  async function loadOllama(request: FastifyRequest, id: string) {
    await requireSuperAdmin(request);
    const provider = await db.aiProvider.findFirst({ where: { id, organizationId: null, type: 'OLLAMA' } });
    if (!provider) throw notFound('Platform Ollama provider');
    return { provider, admin: new OllamaAdmin(providerConfigFromRecord(provider, runtime())) };
  }

  function pullJobDto(job: Job<OllamaPullJob>, state: string): OllamaPullJobDto {
    const progress = (typeof job.progress === 'object' ? job.progress : null) as OllamaPullProgressData | null;
    return {
      id: job.id!,
      model: job.data.model,
      state: (['waiting', 'active', 'completed', 'failed'].includes(state) ? state : 'waiting') as OllamaPullJobDto['state'],
      status: progress?.status ?? null,
      completedBytes: progress?.completed ?? null,
      totalBytes: progress?.total ?? null,
      error: job.failedReason ?? null,
      createdAt: new Date(job.timestamp).toISOString(),
      finishedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
    };
  }

  app.get(
    '/ai-providers/:id/ollama',
    { schema: { tags, summary: 'Ollama status and loaded models', params: idParams, response: { 200: ollamaStatusDto } } },
    async (request) => {
      const { admin } = await loadOllama(request, request.params.id);
      try {
        const [version, running] = await Promise.all([admin.version(), admin.running()]);
        return {
          reachable: true,
          version,
          running: running.map((r) => ({
            name: r.name,
            sizeBytes: r.size,
            sizeVramBytes: r.size_vram,
            contextLength: r.context_length ?? null,
            expiresAt: r.expires_at ?? null,
          })),
          pullAllowlist: deps.env.OLLAMA_PULL_ALLOWLIST,
          error: null,
        };
      } catch (err) {
        return { reachable: false, version: null, running: [], pullAllowlist: deps.env.OLLAMA_PULL_ALLOWLIST, error: (err as Error).message };
      }
    },
  );

  app.post(
    '/ai-providers/:id/ollama/pull',
    { schema: { tags, summary: 'Download a model (background job)', params: idParams, body: ollamaPullBody, response: { 202: ollamaPullJobDto } } },
    async (request, reply) => {
      const { provider } = await loadOllama(request, request.params.id);
      const { model } = request.body;
      if (!matchesAllowlist(model, deps.env.OLLAMA_PULL_ALLOWLIST)) {
        throw forbidden(`"${model}" is not in the download allowlist (${deps.env.OLLAMA_PULL_ALLOWLIST.join(', ') || 'empty'})`);
      }
      const inFlight = await deps.queues.ollama.getJobs(['waiting', 'active', 'delayed'], 0, 50);
      const dup = inFlight.find((j) => j.data.providerId === provider.id && j.data.model === model);
      if (dup) return reply.status(202).send(pullJobDto(dup, await dup.getState()));
      const job = await deps.queues.ollama.add(
        'pull',
        { providerId: provider.id, model, requestedByUserId: request.auth.kind === 'user' ? request.auth.userId : '' },
        { attempts: 2, backoff: { type: 'exponential', delay: 10_000 } },
      );
      await audit(request, { action: 'ollama.pull_requested', targetType: 'ai_provider', targetId: provider.id, metadata: { model } });
      return reply.status(202).send(pullJobDto(job, 'waiting'));
    },
  );

  app.get(
    '/ai-providers/:id/ollama/pulls',
    { schema: { tags, summary: 'Recent model downloads', params: idParams, response: { 200: z.object({ data: z.array(ollamaPullJobDto) }) } } },
    async (request) => {
      const { provider } = await loadOllama(request, request.params.id);
      const out: OllamaPullJobDto[] = [];
      for (const state of ['active', 'waiting', 'failed', 'completed'] as const) {
        const jobs = await deps.queues.ollama.getJobs([state], 0, 20);
        for (const j of jobs) if (j.data.providerId === provider.id) out.push(pullJobDto(j, state));
      }
      out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { data: out.slice(0, 30) };
    },
  );

  app.post(
    '/ai-providers/:id/ollama/load',
    { schema: { tags, summary: 'Load (warm up) a model', params: idParams, body: ollamaModelBody, response: { 200: okResponse } } },
    async (request) => {
      const { provider, admin } = await loadOllama(request, request.params.id);
      await admin.load(request.body.model, deps.env.OLLAMA_KEEP_ALIVE);
      await audit(request, { action: 'ollama.model_loaded', targetType: 'ai_provider', targetId: provider.id, metadata: { model: request.body.model } });
      return { ok: true as const };
    },
  );

  app.post(
    '/ai-providers/:id/ollama/unload',
    { schema: { tags, summary: 'Unload a model from memory', params: idParams, body: ollamaModelBody, response: { 200: okResponse } } },
    async (request) => {
      const { provider, admin } = await loadOllama(request, request.params.id);
      await admin.unload(request.body.model);
      await audit(request, { action: 'ollama.model_unloaded', targetType: 'ai_provider', targetId: provider.id, metadata: { model: request.body.model } });
      return { ok: true as const };
    },
  );

  app.delete(
    '/ai-providers/:id/ollama/models',
    { schema: { tags, summary: 'Delete a model from disk', params: idParams, body: ollamaModelBody, response: { 200: okResponse } } },
    async (request) => {
      const { provider, admin } = await loadOllama(request, request.params.id);
      await admin.remove(request.body.model);
      await db.aiModel.updateMany({ where: { providerId: provider.id, name: request.body.model }, data: { status: 'NOT_INSTALLED' } });
      await audit(request, { action: 'ollama.model_deleted', targetType: 'ai_provider', targetId: provider.id, metadata: { model: request.body.model } });
      return { ok: true as const };
    },
  );

  // ---------------- Models ----------------

  app.get(
    '/ai-models',
    { schema: { tags: ['ai-models'], summary: 'Models visible to the organization', querystring: listAiModelsQuery, response: { 200: z.object({ data: z.array(aiModelDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'models:read');
      const all = request.query.all === 'true';
      if (all && !t.permissions.has('models:manage')) throw forbidden('Listing disabled models requires models:manage');
      const superAdmin = await isSuperAdmin(request);
      const org = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
      const rows = await db.aiModel.findMany({
        where: {
          ...visibleTo(t.organizationId),
          ...(all ? {} : { isEnabled: true, provider: { isEnabled: true } }),
          ...(request.query.capability ? { capabilities: { has: request.query.capability } } : {}),
        },
        include: { provider: true },
        orderBy: [{ organizationId: { sort: 'asc', nulls: 'first' } }, { displayName: 'asc' }],
      });
      return {
        data: rows.map((m) => {
          const canManage = m.organizationId === null ? superAdmin : m.organizationId === t.organizationId && t.permissions.has('models:manage');
          return toAiModelDto(m, modelUsability(m, org, request.query.capability), canManage);
        }),
      };
    },
  );

  app.patch(
    '/ai-models/:id',
    { schema: { tags: ['ai-models'], summary: 'Update model settings', params: idParams, body: updateAiModelBody, response: { 200: aiModelDto } } },
    async (request) => {
      const t = await requireTenant(request, 'models:read');
      const model = await db.aiModel.findFirst({ where: { id: request.params.id, ...visibleTo(t.organizationId) }, include: { provider: true } });
      if (!model) throw notFound('Model');
      if (model.organizationId === null) await requireSuperAdmin(request);
      else if (!roleCan(t.role, 'models:manage')) throw forbidden();
      const body = request.body;
      const data: Prisma.AiModelUncheckedUpdateInput = {};
      if (body.displayName !== undefined) data.displayName = body.displayName;
      if (body.alias !== undefined && body.alias !== model.alias) {
        const alias = await uniqueAlias(db, body.alias, { organizationId: model.organizationId, providerName: model.provider.name }, model.id);
        if (alias !== body.alias) throw conflict(`Alias "${body.alias}" is already in use`);
        data.alias = body.alias;
      }
      if (body.capabilities !== undefined) data.capabilities = body.capabilities;
      if (body.contextWindow !== undefined) data.contextWindow = body.contextWindow;
      if (body.maxOutputTokens !== undefined) data.maxOutputTokens = body.maxOutputTokens;
      const ctx = body.contextWindow ?? model.contextWindow;
      const maxOut = body.maxOutputTokens ?? model.maxOutputTokens;
      if (maxOut >= ctx) throw badRequest('maxOutputTokens must be smaller than contextWindow');
      if (body.isEnabled !== undefined) data.isEnabled = body.isEnabled;
      if (body.inputCostPer1M !== undefined) data.inputCostPer1M = body.inputCostPer1M;
      if (body.outputCostPer1M !== undefined) data.outputCostPer1M = body.outputCostPer1M;
      if (body.fallbackModelId !== undefined) {
        if (body.fallbackModelId === model.id) throw badRequest('A model cannot fall back to itself');
        if (body.fallbackModelId) {
          const fb = await db.aiModel.findFirst({ where: { id: body.fallbackModelId, ...visibleTo(t.organizationId) } });
          if (!fb) throw badRequest('Fallback model not found');
          if (model.organizationId === null && fb.organizationId !== null) throw badRequest('Platform models can only fall back to platform models');
        }
        data.fallbackModelId = body.fallbackModelId;
      }
      if (body.settings !== undefined) {
        const current = (model.settings && typeof model.settings === 'object' && !Array.isArray(model.settings) ? model.settings : {}) as Prisma.JsonObject;
        data.settings = { ...current, ...body.settings } as Prisma.InputJsonObject;
      }
      const updated = await db.aiModel.update({ where: { id: model.id }, data, include: { provider: true } });
      await audit(request, {
        organizationId: model.organizationId,
        action: 'model.updated',
        targetType: 'ai_model',
        targetId: model.id,
        metadata: { fields: Object.keys(body) },
      });
      const org = await db.organization.findUniqueOrThrow({ where: { id: t.organizationId } });
      return toAiModelDto(updated, modelUsability(updated, org), true);
    },
  );

};
