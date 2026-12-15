import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { assertSafePublicUrl } from '@xy/ai-core';
import { encryptSecret, secretHint } from '@xy/authentication';
import { Prisma, type MtModel, type TranslationRoute } from '@xy/database';
import { visibleTo } from '@xy/platform';
import {
  createTranslationRouteBody,
  installMtModelBody,
  mtCatalogEntryDto,
  mtModelDto,
  translationRouteDto,
  translationServiceStatusDto,
  translationSettingsDto,
  translationStatsDto,
  translationStatsQuery,
  updateMtModelBody,
  updateTranslationRouteBody,
  updateTranslationSettingsBody,
  type EngineChoice,
  type Formality,
  type MtModelDto,
  type TranslationRouteDto,
} from '@xy/shared';
import {
  canonicalList,
  defaultLlm,
  findEngine,
  languageName,
  LLM_LANGUAGES_SETTING,
  loadEngineContext,
  loadLlmLanguages,
  normalizeRouteLang,
  syncMtModels,
  tryNormalizeLanguage,
  type EngineContext,
  type ServiceModel,
} from '@xy/translation';
import { AppError, badRequest, forbidden, notFound } from '../lib/errors';
import { isSuperAdmin, requireSuperAdmin, requireTenant } from '../plugins/auth';
import { audit } from '../services/audit';

/**
 * Translation engine management for the dashboard (camelCase): MT models and licenses
 * (super admin), language-pair routes (platform: super admin; organization: translation:manage),
 * organization settings, the LLM language list, and statistics.
 */

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);

function familyOfRepo(repo: string): string | null {
  const r = repo.toLowerCase();
  if (r.includes('m2m100')) return 'M2M100';
  if (r.includes('nllb')) return 'NLLB';
  if (r.includes('opus-mt') || r.includes('opus_mt') || r.includes('marian')) return 'OPUS_MT';
  return null;
}

function toMtModelDto(m: MtModel, live: ServiceModel | undefined): MtModelDto {
  return {
    id: m.id,
    family: m.family,
    displayName: m.displayName,
    repo: m.repo,
    revision: m.revision,
    version: m.version,
    license: m.license,
    commercialUse: m.commercialUse,
    licenseAcknowledged: m.licenseAcknowledgedAt !== null,
    languages: m.languages,
    pairs: Array.isArray(m.pairs) ? (m.pairs as Array<{ source: string; target: string }>) : null,
    sizeBytes: m.sizeBytes !== null ? Number(m.sizeBytes) : null,
    status: m.status,
    isEnabled: m.isEnabled,
    error: m.error,
    installedAt: iso(m.installedAt),
    loaded: live ? live.loaded : null,
    installProgress: live?.status === 'installing' ? (live.progress ?? { phase: 'installing', completed: null, total: null }) : null,
  };
}

export const translationAdminRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const { db, env } = deps;
  const rt = deps.translation;
  const tags = ['translation-admin'];
  const idParams = z.object({ id: z.string().min(1).max(120) });
  const uuidParams = z.object({ id: z.uuid() });

  const liveModels = async (): Promise<Map<string, ServiceModel>> => {
    if (!rt.mt) return new Map();
    try {
      return new Map((await rt.mt.models()).map((m) => [m.id, m]));
    } catch {
      return new Map();
    }
  };

  // ------------------------------------------------------------ MT models

  app.get(
    '/translation/models',
    { schema: { tags, summary: 'Installed MT models and their license/enable state', response: { 200: z.object({ data: z.array(mtModelDto) }) } } },
    async (request) => {
      await requireTenant(request, 'translation:use');
      const [rows, live] = await Promise.all([db.mtModel.findMany({ orderBy: [{ family: 'asc' }, { id: 'asc' }] }), liveModels()]);
      return { data: rows.map((m) => toMtModelDto(m, live.get(m.id))) };
    },
  );

  app.get(
    '/translation/catalog',
    { schema: { tags, summary: 'Installable MT models offered by the translation service', response: { 200: z.object({ data: z.array(mtCatalogEntryDto) }) } } },
    async (request) => {
      await requireSuperAdmin(request);
      if (!rt.mt) throw new AppError('TRANSLATION_SERVICE_UNAVAILABLE', 'TRANSLATE_BASE_URL is not configured');
      const [catalog, rows] = await Promise.all([rt.mt.catalog(), db.mtModel.findMany({ select: { repo: true } })]);
      const installed = new Set(rows.map((r) => r.repo.toLowerCase()));
      return {
        data: catalog.map((c) => {
          const blocked = c.commercial_use === false && !rt.allowNonCommercialModels;
          return {
            repo: c.repo,
            family: c.family,
            name: c.name,
            description: c.description,
            license: c.license,
            commercialUse: c.commercial_use,
            approxDownloadMb: c.approx_download_mb,
            languages: Array.isArray(c.languages) ? c.languages.length : typeof c.languages === 'number' ? c.languages : null,
            installed: installed.has(c.repo.toLowerCase()),
            allowed: !blocked,
            blockedReason: blocked ? `Non-commercial license (${c.license ?? 'unknown'}); set ALLOW_NON_COMMERCIAL_MT_MODELS=true only for non-commercial use` : null,
          };
        }),
      };
    },
  );

  app.post(
    '/translation/models/install',
    {
      schema: {
        tags,
        summary: 'Install a CTranslate2 model from Hugging Face (background job; the model starts disabled)',
        body: installMtModelBody,
        response: { 202: z.object({ jobId: z.string(), modelId: z.string() }) },
      },
    },
    async (request, reply) => {
      const user = await requireSuperAdmin(request);
      if (!rt.mt) throw new AppError('TRANSLATION_SERVICE_UNAVAILABLE', 'TRANSLATE_BASE_URL is not configured');
      const { repo, revision, force } = request.body;
      const family = familyOfRepo(repo);
      if (!family) throw badRequest('Supported families: M2M100, OPUS-MT (Marian) and NLLB');
      const entry = (await rt.mt.catalog().catch(() => [])).find((c) => c.repo.toLowerCase() === repo.toLowerCase());
      if (entry?.commercial_use === false && !rt.allowNonCommercialModels) {
        throw forbidden(`${repo} has a non-commercial license (${entry.license ?? 'unknown'}). Set ALLOW_NON_COMMERCIAL_MT_MODELS=true only for non-commercial use.`);
      }
      const modelId = repo.split('/')[1]!.toLowerCase();
      const inFlight = await deps.queues.translateAdmin.getJobs(['waiting', 'active', 'delayed'], 0, 50);
      const dup = inFlight.find((j) => j.data.repo.toLowerCase() === repo.toLowerCase());
      if (dup) return reply.status(202).send({ jobId: String(dup.id), modelId });

      const existing = await db.mtModel.findUnique({ where: { id: modelId } });
      if (existing && existing.status === 'INSTALLED' && !force) throw new AppError('CONFLICT', `${modelId} is already installed (use force to reinstall)`);
      await db.mtModel.upsert({
        where: { id: modelId },
        create: {
          id: modelId,
          family,
          displayName: entry?.name ?? repo.split('/')[1]!,
          repo,
          revision: revision ?? null,
          license: entry?.license ?? null,
          commercialUse: entry?.commercial_use ?? null,
          languages: Array.isArray(entry?.languages) ? canonicalList(entry.languages as string[]) : [],
          status: 'INSTALLING',
          isEnabled: false,
        },
        update: { status: 'INSTALLING', error: null },
      });
      const job = await deps.queues.translateAdmin.add('install', { repo, revision: revision ?? null, force, requestedByUserId: user.userId }, { attempts: 1 });
      await audit(request, { action: 'translation.model_install_requested', targetType: 'mt_model', targetId: modelId, metadata: { repo, revision: revision ?? null } });
      return reply.status(202).send({ jobId: String(job.id), modelId });
    },
  );

  app.patch(
    '/translation/models/:id',
    { schema: { tags, summary: 'Acknowledge the license and/or enable or disable an MT model', params: idParams, body: updateMtModelBody, response: { 200: mtModelDto } } },
    async (request) => {
      const user = await requireSuperAdmin(request);
      const m = await db.mtModel.findUnique({ where: { id: request.params.id } });
      if (!m) throw notFound('MT model');
      const body = request.body;
      const data: Prisma.MtModelUpdateInput = {};
      const acknowledged = body.acknowledgeLicense === true || m.licenseAcknowledgedAt !== null;
      if (body.acknowledgeLicense) {
        data.licenseAcknowledgedAt = new Date();
        data.licenseAcknowledgedById = user.userId;
      }
      if (body.isEnabled === true) {
        if (m.status !== 'INSTALLED') throw new AppError('CONFLICT', `The model is ${m.status.toLowerCase()}`);
        if (!acknowledged) throw new AppError('LICENSE_REVIEW_REQUIRED', `Review the license (${m.license ?? 'unknown'}) and acknowledge it before enabling this model`);
        if (m.commercialUse === false && !rt.allowNonCommercialModels) {
          throw new AppError('LICENSE_REVIEW_REQUIRED', `Non-commercial license (${m.license ?? 'unknown'}); set ALLOW_NON_COMMERCIAL_MT_MODELS=true only for non-commercial use`);
        }
      }
      if (body.isEnabled !== undefined) data.isEnabled = body.isEnabled;
      const updated = await db.mtModel.update({ where: { id: m.id }, data });
      if (body.acknowledgeLicense) {
        await audit(request, { action: 'translation.model_license_acknowledged', targetType: 'mt_model', targetId: m.id, metadata: { license: m.license } });
      }
      if (body.isEnabled !== undefined && body.isEnabled !== m.isEnabled) {
        await audit(request, { action: body.isEnabled ? 'translation.model_enabled' : 'translation.model_disabled', targetType: 'mt_model', targetId: m.id });
      }
      return toMtModelDto(updated, (await liveModels()).get(m.id));
    },
  );

  app.delete(
    '/translation/models/:id',
    { schema: { tags, summary: 'Remove an MT model from the translation service', params: idParams, response: { 204: z.null() } } },
    async (request, reply) => {
      await requireSuperAdmin(request);
      const m = await db.mtModel.findUnique({ where: { id: request.params.id } });
      if (!m) throw notFound('MT model');
      if (m.family === 'TRANSLATEGEMMA') throw new AppError('CONFLICT', 'TranslateGemma is an Ollama model: delete it from the Ollama provider page');
      if (rt.mt && m.status !== 'MISSING') {
        try {
          await rt.mt.remove(m.id);
        } catch (err) {
          if ((err as { code?: string }).code !== 'MODEL_UNAVAILABLE') throw err;
        }
      }
      await db.mtModel.delete({ where: { id: m.id } });
      await audit(request, { action: 'translation.model_deleted', targetType: 'mt_model', targetId: m.id });
      return reply.status(204).send(null);
    },
  );

  for (const action of ['load', 'unload'] as const) {
    app.post(
      `/translation/models/:id/${action}`,
      { schema: { tags, summary: action === 'load' ? 'Load a model into memory' : 'Unload a model from memory', params: idParams, response: { 200: z.object({ ok: z.literal(true) }) } } },
      async (request) => {
        await requireSuperAdmin(request);
        if (!rt.mt) throw new AppError('TRANSLATION_SERVICE_UNAVAILABLE', 'TRANSLATE_BASE_URL is not configured');
        const m = await db.mtModel.findUnique({ where: { id: request.params.id } });
        if (!m || m.family === 'TRANSLATEGEMMA') throw notFound('MT model');
        await (action === 'load' ? rt.mt.load(m.id) : rt.mt.unload(m.id));
        return { ok: true as const };
      },
    );
  }

  app.post(
    '/translation/models/sync',
    {
      schema: {
        tags,
        summary: 'Re-read installed models from the translation service and TranslateGemma models from Ollama',
        response: { 200: z.object({ serviceReachable: z.boolean(), added: z.array(z.string()), updated: z.array(z.string()), missing: z.array(z.string()), error: z.string().nullable() }) },
      },
    },
    async (request) => {
      await requireSuperAdmin(request);
      const r = await syncMtModels(rt);
      return { ...r, error: r.error ?? null };
    },
  );

  app.get(
    '/translation/service',
    { schema: { tags, summary: 'Translation service status, resource metrics and model installs', response: { 200: translationServiceStatusDto } } },
    async (request) => {
      await requireSuperAdmin(request);
      const installs = [];
      for (const state of ['active', 'waiting', 'failed', 'completed'] as const) {
        for (const j of await deps.queues.translateAdmin.getJobs([state], 0, 10)) {
          const p = (j.progress ?? {}) as { phase?: string; completed?: number | null; total?: number | null };
          installs.push({
            jobId: String(j.id),
            repo: j.data.repo,
            state,
            phase: p.phase ?? null,
            completed: p.completed ?? null,
            total: p.total ?? null,
            error: j.failedReason ?? null,
            createdAt: new Date(j.timestamp).toISOString(),
          });
        }
      }
      installs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (!rt.mt) return { configured: false, reachable: false, version: null, error: 'TRANSLATE_BASE_URL is not configured', metrics: null, installs: installs.slice(0, 20) };
      try {
        const [health, metrics] = await Promise.all([rt.mt.health(), rt.mt.metrics().catch(() => null)]);
        return {
          configured: true,
          reachable: true,
          version: health.version ?? null,
          error: null,
          metrics: metrics
            ? {
                cpuPercent: metrics.process?.cpu_percent ?? null,
                rssBytes: metrics.process?.rss_bytes ?? null,
                memoryLimitBytes: metrics.cgroup?.memory_limit_bytes ?? null,
                loadedModels: (metrics.loaded_models ?? []).map((m) => m.id),
                requests: metrics.counters?.requests ?? 0,
                segments: metrics.counters?.segments ?? 0,
                characters: metrics.counters?.characters ?? 0,
                errors: metrics.counters?.errors ?? 0,
              }
            : null,
          installs: installs.slice(0, 20),
        };
      } catch (err) {
        return { configured: true, reachable: false, version: null, error: (err as Error).message, metrics: null, installs: installs.slice(0, 20) };
      }
    },
  );

  // ------------------------------------------------------------ LLM languages (platform)

  const llmLanguagesDto = z.object({ languages: z.array(z.object({ code: z.string(), name: z.string() })) });

  app.get(
    '/translation/llm-languages',
    { schema: { tags, summary: 'Languages offered for LLM translation', response: { 200: llmLanguagesDto } } },
    async (request) => {
      await requireTenant(request, 'translation:use');
      const codes = canonicalList(await loadLlmLanguages(db));
      return { languages: codes.map((code) => ({ code, name: languageName(code) })) };
    },
  );

  app.put(
    '/translation/llm-languages',
    {
      schema: {
        tags,
        summary: 'Set the languages offered for LLM translation (platform-wide)',
        body: z.object({ languages: z.array(z.string().min(2).max(35)).min(1).max(400) }),
        response: { 200: llmLanguagesDto },
      },
    },
    async (request) => {
      const user = await requireSuperAdmin(request);
      const invalid = request.body.languages.filter((c) => !tryNormalizeLanguage(c));
      if (invalid.length) throw badRequest(`Invalid language codes: ${invalid.slice(0, 10).join(', ')}`);
      const codes = canonicalList(request.body.languages);
      await db.systemSetting.upsert({
        where: { key: LLM_LANGUAGES_SETTING },
        create: { key: LLM_LANGUAGES_SETTING, value: codes, updatedById: user.userId },
        update: { value: codes, updatedById: user.userId },
      });
      await audit(request, { action: 'translation.llm_languages_updated', metadata: { count: codes.length } });
      return { languages: codes.map((code) => ({ code, name: languageName(code) })) };
    },
  );

  // ------------------------------------------------------------ language-pair routes

  function routeAvailability(ctx: EngineContext, r: TranslationRoute): { available: boolean; reason: string | null } {
    if (r.model) {
      const e = findEngine(ctx, r.model, r.engine);
      if (!e) return { available: false, reason: `"${r.model}" was not found` };
      return { available: e.available, reason: e.reason };
    }
    if (r.engine === 'LLM') {
      const e = defaultLlm(ctx);
      return e ? { available: true, reason: null } : { available: false, reason: 'No LLM is available' };
    }
    return ctx.engines.some((e) => e.type === 'MT' && e.available) ? { available: true, reason: null } : { available: false, reason: 'No MT model is enabled' };
  }

  const toRouteDto = (ctx: EngineContext, r: TranslationRoute, canManage: boolean): TranslationRouteDto => {
    const a = routeAvailability(ctx, r);
    return {
      id: r.id,
      scope: r.organizationId ? 'ORGANIZATION' : 'PLATFORM',
      sourceLang: r.sourceLang,
      targetLang: r.targetLang,
      engine: r.engine,
      model: r.model,
      priority: r.priority,
      isEnabled: r.isEnabled,
      canManage,
      available: r.isEnabled && a.available,
      unavailableReason: r.isEnabled ? a.reason : 'Disabled',
      createdAt: r.createdAt.toISOString(),
    };
  };

  app.get(
    '/translation/routes',
    { schema: { tags, summary: 'Language-pair routes (organization and platform)', response: { 200: z.object({ data: z.array(translationRouteDto) }) } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use');
      const [ctx, rows, superAdmin] = await Promise.all([
        loadEngineContext(rt, t.organizationId, env.DEFAULT_CHAT_MODEL),
        db.translationRoute.findMany({
          where: { OR: [{ organizationId: t.organizationId }, { organizationId: null }] },
          orderBy: [{ organizationId: { sort: 'asc', nulls: 'last' } }, { priority: 'asc' }, { createdAt: 'asc' }],
        }),
        isSuperAdmin(request),
      ]);
      const canManageOrg = t.permissions.has('translation:manage');
      return { data: rows.map((r) => toRouteDto(ctx, r, r.organizationId ? canManageOrg : superAdmin)) };
    },
  );

  async function checkRouteBody(ctx: EngineContext, body: { sourceLang?: string; targetLang?: string; engine?: 'MT' | 'LLM'; model?: string | null }, current?: TranslationRoute) {
    const out: { sourceLang?: string; targetLang?: string } = {};
    for (const key of ['sourceLang', 'targetLang'] as const) {
      const v = body[key];
      if (v === undefined) continue;
      const code = normalizeRouteLang(v);
      if (!code) throw badRequest(`${key}: "${v}" is not a valid language code`);
      out[key] = code;
    }
    const engine = body.engine ?? current?.engine;
    const model = body.model !== undefined ? body.model : current?.model;
    if (model) {
      const e = findEngine(ctx, model, engine);
      if (!e) throw badRequest(`${engine === 'MT' ? 'MT model' : 'LLM'} "${model}" was not found`);
    }
    const src = out.sourceLang ?? current?.sourceLang;
    const tgt = out.targetLang ?? current?.targetLang;
    if (src && tgt && src !== '*' && src === tgt) throw badRequest('Source and target language are the same');
    return out;
  }

  async function canManageRoute(request: Parameters<typeof requireTenant>[0], orgId: string, route: { organizationId: string | null }) {
    if (route.organizationId === null) {
      if (!(await isSuperAdmin(request))) throw forbidden('Platform routes are managed by platform administrators');
    } else if (route.organizationId !== orgId) throw notFound('Route');
  }

  app.post(
    '/translation/routes',
    { schema: { tags, summary: 'Create a language-pair route', body: createTranslationRouteBody, response: { 201: translationRouteDto } } },
    async (request, reply) => {
      const body = request.body;
      const t = await requireTenant(request, body.scope === 'PLATFORM' ? 'translation:use' : 'translation:manage');
      if (body.scope === 'PLATFORM') await requireSuperAdmin(request);
      const ctx = await loadEngineContext(rt, t.organizationId, env.DEFAULT_CHAT_MODEL);
      const langs = await checkRouteBody(ctx, body);
      const route = await db.translationRoute.create({
        data: {
          organizationId: body.scope === 'PLATFORM' ? null : t.organizationId,
          sourceLang: langs.sourceLang!,
          targetLang: langs.targetLang!,
          engine: body.engine,
          model: body.model,
          priority: body.priority,
          isEnabled: body.isEnabled,
        },
      });
      await audit(request, {
        organizationId: route.organizationId,
        action: 'translation.route_created',
        targetType: 'translation_route',
        targetId: route.id,
        metadata: { sourceLang: route.sourceLang, targetLang: route.targetLang, engine: route.engine, model: route.model },
      });
      return reply.status(201).send(toRouteDto(ctx, route, true));
    },
  );

  app.patch(
    '/translation/routes/:id',
    { schema: { tags, summary: 'Update a language-pair route', params: uuidParams, body: updateTranslationRouteBody, response: { 200: translationRouteDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use');
      const route = await db.translationRoute.findUnique({ where: { id: request.params.id } });
      if (!route) throw notFound('Route');
      await canManageRoute(request, t.organizationId, route);
      if (route.organizationId && !t.permissions.has('translation:manage')) throw forbidden();
      const ctx = await loadEngineContext(rt, t.organizationId, env.DEFAULT_CHAT_MODEL);
      const langs = await checkRouteBody(ctx, request.body, route);
      const updated = await db.translationRoute.update({
        where: { id: route.id },
        data: {
          ...langs,
          engine: request.body.engine,
          model: request.body.model,
          priority: request.body.priority,
          isEnabled: request.body.isEnabled,
        },
      });
      await audit(request, { organizationId: route.organizationId, action: 'translation.route_updated', targetType: 'translation_route', targetId: route.id });
      return toRouteDto(ctx, updated, true);
    },
  );

  app.delete(
    '/translation/routes/:id',
    { schema: { tags, summary: 'Delete a language-pair route', params: uuidParams, response: { 204: z.null() } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:use');
      const route = await db.translationRoute.findUnique({ where: { id: request.params.id } });
      if (!route) throw notFound('Route');
      await canManageRoute(request, t.organizationId, route);
      if (route.organizationId && !t.permissions.has('translation:manage')) throw forbidden();
      await db.translationRoute.delete({ where: { id: route.id } });
      await audit(request, { organizationId: route.organizationId, action: 'translation.route_deleted', targetType: 'translation_route', targetId: route.id });
      return reply.status(204).send(null);
    },
  );

  // ------------------------------------------------------------ organization settings

  async function settingsDto(orgId: string) {
    const s = await db.translationSettings.findUnique({ where: { organizationId: orgId } });
    return {
      defaultEngine: ((s?.defaultEngine as EngineChoice | undefined) ?? 'auto') as EngineChoice,
      defaultLlmModelId: s?.defaultLlmModelId ?? null,
      formality: ((s?.formality as Formality | undefined) ?? 'default') as Formality,
      styleGuide: s?.styleGuide ?? null,
      instructions: s?.instructions ?? null,
      cacheEnabled: s?.cacheEnabled ?? true,
      cacheTtlDays: s?.cacheTtlDays ?? 30,
      jobRetentionDays: s?.jobRetentionDays ?? 30,
      webhookUrl: s?.webhookUrl ?? null,
      hasWebhookSecret: !!s?.encryptedWebhookSecret,
      webhookSecretHint: s?.webhookSecretHint ?? null,
    };
  }

  app.get(
    '/translation/settings',
    { schema: { tags, summary: 'Organization translation settings', response: { 200: translationSettingsDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use');
      return settingsDto(t.organizationId);
    },
  );

  app.put(
    '/translation/settings',
    { schema: { tags, summary: 'Update organization translation settings', body: updateTranslationSettingsBody, response: { 200: translationSettingsDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:manage');
      const body = request.body;
      if (body.defaultLlmModelId) {
        const m = await db.aiModel.findFirst({ where: { id: body.defaultLlmModelId, ...visibleTo(t.organizationId), capabilities: { has: 'chat' } } });
        if (!m) throw badRequest('defaultLlmModelId: chat model not found');
      }
      if (body.webhookUrl && !rt.allowPrivateWebhooks) {
        try {
          const url = assertSafePublicUrl(body.webhookUrl);
          if (url.protocol !== 'https:') throw new Error('must use https');
        } catch (err) {
          throw badRequest(`webhookUrl: ${(err as Error).message}`);
        }
      }
      const data = {
        defaultEngine: body.defaultEngine,
        defaultLlmModelId: body.defaultLlmModelId,
        formality: body.formality,
        styleGuide: body.styleGuide,
        instructions: body.instructions,
        cacheEnabled: body.cacheEnabled,
        cacheTtlDays: body.cacheTtlDays,
        jobRetentionDays: body.jobRetentionDays,
        webhookUrl: body.webhookUrl,
        ...(body.webhookSecret !== undefined
          ? {
              encryptedWebhookSecret: body.webhookSecret ? encryptSecret(body.webhookSecret, deps.keyring) : null,
              webhookSecretHint: body.webhookSecret ? secretHint(body.webhookSecret) : null,
            }
          : {}),
      };
      await db.translationSettings.upsert({ where: { organizationId: t.organizationId }, create: { organizationId: t.organizationId, ...data }, update: data });
      await audit(request, {
        organizationId: t.organizationId,
        action: 'translation.settings_updated',
        metadata: { fields: Object.keys(body).filter((k) => k !== 'webhookSecret').concat(body.webhookSecret !== undefined ? ['webhookSecret'] : []) },
      });
      return settingsDto(t.organizationId);
    },
  );

  // ------------------------------------------------------------ statistics

  app.get(
    '/translation/stats',
    { schema: { tags, summary: 'Translation volume, throughput and failures', querystring: translationStatsQuery, response: { 200: translationStatsDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use');
      const interval = request.query.interval;
      const to = request.query.to ? new Date(request.query.to) : new Date();
      const from = request.query.from ? new Date(request.query.from) : new Date(to.getTime() - 7 * 86_400_000);
      if (from >= to) throw badRequest('"from" must be before "to"');
      if (to.getTime() - from.getTime() > 400 * 86_400_000) throw badRequest('Range is limited to 400 days');
      if (interval === 'hour' && to.getTime() - from.getTime() > 14 * 86_400_000) throw badRequest('Hourly series are limited to 14 days');
      const where = Prisma.sql`organization_id = ${t.organizationId}::uuid AND created_at >= ${from} AND created_at < ${to}
        AND kind::text IN ('TRANSLATION', 'AI_TRANSLATION')`;
      const ok = Prisma.sql`status = 'SUCCEEDED'`;
      const [summaryRows, seriesRows, modelRows, jobRows] = await Promise.all([
        db.$queryRaw<Array<Record<string, unknown>>>`
          SELECT count(*) AS requests,
                 coalesce(sum(segments) FILTER (WHERE ${ok}), 0) AS segments,
                 coalesce(sum(characters) FILTER (WHERE ${ok}), 0) AS characters,
                 coalesce(sum(words) FILTER (WHERE ${ok}), 0) AS words,
                 coalesce(sum(segments) FILTER (WHERE NOT ${ok}), 0) AS failed_segments,
                 coalesce(sum(cached_segments), 0) AS cached_segments,
                 coalesce(sum(input_tokens), 0) AS input_tokens,
                 coalesce(sum(output_tokens), 0) AS output_tokens,
                 avg(duration_ms) FILTER (WHERE ${ok}) AS avg_duration,
                 sum(duration_ms) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS busy_ms,
                 sum(segments - cached_segments) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS timed_segments,
                 sum(characters) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS timed_characters,
                 sum(words) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS timed_words
          FROM usage_records WHERE ${where}`,
        db.$queryRaw<Array<Record<string, unknown>>>`
          SELECT date_trunc(${interval}, created_at, 'UTC') AS bucket,
                 coalesce(sum(segments) FILTER (WHERE ${ok}), 0) AS segments,
                 coalesce(sum(characters) FILTER (WHERE ${ok}), 0) AS characters,
                 coalesce(sum(words) FILTER (WHERE ${ok}), 0) AS words,
                 coalesce(sum(segments) FILTER (WHERE NOT ${ok}), 0) AS failed_segments
          FROM usage_records WHERE ${where}
          GROUP BY 1 ORDER BY 1`,
        db.$queryRaw<Array<Record<string, unknown>>>`
          SELECT kind::text AS kind, model_name,
                 count(*) AS requests,
                 coalesce(sum(segments) FILTER (WHERE ${ok}), 0) AS segments,
                 coalesce(sum(characters) FILTER (WHERE ${ok}), 0) AS characters,
                 coalesce(sum(words) FILTER (WHERE ${ok}), 0) AS words,
                 coalesce(sum(segments) FILTER (WHERE NOT ${ok}), 0) AS failed_segments,
                 sum(duration_ms) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS busy_ms,
                 sum(segments - cached_segments) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS timed_segments,
                 sum(characters) FILTER (WHERE ${ok} AND duration_ms IS NOT NULL) AS timed_characters
          FROM usage_records WHERE ${where}
          GROUP BY 1, 2 ORDER BY segments DESC LIMIT 50`,
        db.translationJob.groupBy({ by: ['status'], where: { organizationId: t.organizationId, createdAt: { gte: from, lt: to } }, _count: { _all: true } }),
      ]);
      const s = summaryRows[0] ?? {};
      const rate = (n: unknown, ms: unknown, per: number) => (num(ms) > 0 ? Math.round((num(n) / num(ms)) * per * 10) / 10 : null);
      const step = interval === 'hour' ? 3_600_000 : 86_400_000;
      const byBucket = new Map(seriesRows.map((r) => [new Date(r.bucket as Date).getTime(), r]));
      const start = new Date(from);
      if (interval === 'day') start.setUTCHours(0, 0, 0, 0);
      else start.setUTCMinutes(0, 0, 0);
      const series = [];
      for (let ts = start.getTime(); ts < to.getTime(); ts += step) {
        const r = byBucket.get(ts);
        series.push({ bucket: new Date(ts).toISOString(), segments: num(r?.segments), characters: num(r?.characters), words: num(r?.words), failedSegments: num(r?.failed_segments) });
      }
      const jobs = Object.fromEntries(jobRows.map((r) => [r.status, r._count._all])) as Record<string, number>;
      return {
        from: from.toISOString(),
        to: to.toISOString(),
        interval,
        summary: {
          requests: num(s.requests),
          segments: num(s.segments),
          characters: num(s.characters),
          words: num(s.words),
          failedSegments: num(s.failed_segments),
          cachedSegments: num(s.cached_segments),
          inputTokens: num(s.input_tokens),
          outputTokens: num(s.output_tokens),
          avgDurationMs: numOrNull(s.avg_duration),
          avgMsPerSegment: num(s.timed_segments) > 0 ? Math.round((num(s.busy_ms) / num(s.timed_segments)) * 10) / 10 : null,
          charactersPerSecond: rate(s.timed_characters, s.busy_ms, 1000),
          wordsPerMinute: rate(s.timed_words, s.busy_ms, 60_000),
        },
        series,
        byModel: modelRows.map((r) => ({
          kind: r.kind as 'TRANSLATION' | 'AI_TRANSLATION',
          model: String(r.model_name),
          requests: num(r.requests),
          segments: num(r.segments),
          characters: num(r.characters),
          words: num(r.words),
          failedSegments: num(r.failed_segments),
          avgMsPerSegment: num(r.timed_segments) > 0 ? Math.round((num(r.busy_ms) / num(r.timed_segments)) * 10) / 10 : null,
          charactersPerSecond: rate(r.timed_characters, r.busy_ms, 1000),
        })),
        jobs: {
          total: Object.values(jobs).reduce((a, b) => a + b, 0),
          queued: jobs.QUEUED ?? 0,
          running: jobs.RUNNING ?? 0,
          completed: jobs.COMPLETED ?? 0,
          partial: jobs.PARTIAL ?? 0,
          failed: jobs.FAILED ?? 0,
          cancelled: jobs.CANCELLED ?? 0,
        },
      };
    },
  );
};
