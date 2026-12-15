import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { PRIORITY } from '@xy/ai-core';
import type { Prisma } from '@xy/database';
import {
  aiTranslateRequest,
  batchTranslateRequest,
  detectRequest,
  detectResponse,
  jobListQuery,
  jobResultsQuery,
  jobResultsResponse,
  languagesQuery,
  languagesResponse,
  postEditRequest,
  postEditResponse,
  proofreadRequest,
  proofreadResponse,
  qaRequest,
  qaResponse,
  terminologyRequest,
  terminologyResponse,
  TERMINAL_JOB_STATUSES,
  translateRequest,
  translateResponse,
  translationJobDto,
  type EngineChoice,
  type Formality,
  type ProtectionOptions,
  type TextFormat,
} from '@xy/shared';
import {
  cancelTranslationJob,
  createTranslationJob,
  engineDto,
  extractTerminology,
  InvalidLanguageError,
  jobDto,
  languageName,
  loadEngineContext,
  loadGlossary,
  normalizeLanguage,
  postEdit,
  proofread,
  qualityCheck,
  resolveCandidates,
  retryTranslationJob,
  translateSegments,
  unitResult,
  type AiTaskInput,
  type EffectiveSettings,
  type JobOptions,
  type NormalizedLanguage,
  type GlossaryTermSpec,
  type PromptStyle,
} from '@xy/translation';
import { AppError, notFound } from '../lib/errors';
import { decodeCursor, pageOf } from '../lib/pagination';
import { SseStream } from '../lib/sse';
import { requireTenant, type TenantContext } from '../plugins/auth';

/**
 * XY Translate integration API (snake_case, API keys allowed): synchronous and batch
 * translation, AI translation tasks, jobs, languages and detection. Independent of any client
 * application's business logic: segments in, validated segments out.
 */

const priorityFor = (t: TenantContext) => (t.source === 'API' ? PRIORITY.API : PRIORITY.INTERACTIVE);

function lang(code: string, field: string): NormalizedLanguage {
  try {
    return normalizeLanguage(code);
  } catch (err) {
    if (err instanceof InvalidLanguageError) throw new AppError('UNSUPPORTED_LANGUAGE', `${field}: ${err.message}`);
    throw err;
  }
}

function idempotencyKey(request: FastifyRequest, prefix: string): string {
  const header = request.headers['idempotency-key'];
  if (typeof header === 'string' && /^[A-Za-z0-9._:-]{8,100}$/.test(header)) return `${prefix}:idem:${header}`;
  return `${prefix}:req:${request.id}`;
}

function clientIdempotencyKey(request: FastifyRequest): string | null {
  const header = request.headers['idempotency-key'];
  if (header === undefined) return null;
  if (typeof header !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(header)) {
    throw new AppError('BAD_REQUEST', 'Idempotency-Key must be 8–100 characters of A–Z, a–z, 0–9, ".", "_", ":" or "-"');
  }
  return header;
}

/** Aborts when the client disconnects before the response is sent. */
function abortOnDisconnect(reply: FastifyReply): AbortController {
  const controller = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller;
}

function segmentsOf(body: { segments?: Array<{ id: string; text: string }>; text?: string }) {
  const segments = body.segments ?? [{ id: '0', text: body.text ?? '' }];
  const seen = new Set<string>();
  for (const s of segments) {
    if (seen.has(s.id)) throw new AppError('BAD_REQUEST', `Duplicate segment id "${s.id}"`);
    seen.add(s.id);
  }
  return segments;
}

function joinText(...parts: Array<string | null | undefined>): string | null {
  const out = parts.map((p) => p?.trim()).filter(Boolean);
  return out.length ? out.join('\n\n') : null;
}

function styleOf(settings: EffectiveSettings, body: { domain?: string; formality?: Formality; style_guide?: string; instructions?: string }): PromptStyle {
  return {
    domain: body.domain,
    formality: body.formality ?? settings.formality,
    styleGuide: joinText(settings.styleGuide, body.style_guide),
    instructions: joinText(settings.instructions, body.instructions),
  };
}

/** engine "auto" may only fall back to LLMs for callers allowed to use them. */
function effectiveEngine(t: TenantContext, engine: EngineChoice): EngineChoice {
  if (engine === 'llm' && !t.permissions.has('ai_translation:use')) {
    throw new AppError('FORBIDDEN', 'LLM translation requires the ai_translation:use permission (API key scope "ai_translate")');
  }
  if (engine === 'auto' && !t.permissions.has('ai_translation:use')) return 'mt';
  return engine;
}

export const translateRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;
  const { db, env } = deps;
  const rt = deps.translation;
  const tags = ['translation'];
  const aiTags = ['ai-translation'];

  const context = (t: TenantContext) => loadEngineContext(rt, t.organizationId, env.DEFAULT_CHAT_MODEL);

  function checkSyncLimits(segments: Array<{ text: string }>) {
    if (segments.length > env.TRANSLATE_SYNC_MAX_SEGMENTS) {
      throw new AppError('PAYLOAD_TOO_LARGE', `At most ${env.TRANSLATE_SYNC_MAX_SEGMENTS} segments per synchronous request; use POST /v1/translate/batch`);
    }
    const chars = segments.reduce((n, s) => n + s.text.length, 0);
    if (chars > env.TRANSLATE_SYNC_MAX_CHARS) {
      throw new AppError('PAYLOAD_TOO_LARGE', `At most ${env.TRANSLATE_SYNC_MAX_CHARS} characters per synchronous request; use POST /v1/translate/batch`);
    }
  }

  // ------------------------------------------------------------ translate

  app.post(
    '/translate',
    {
      schema: {
        tags,
        summary: 'Translate segments (synchronous). Engine "mt" by default; every result carries its segment id and validation.',
        body: translateRequest,
        response: { 200: translateResponse },
      },
    },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const body = request.body;
      const engine = effectiveEngine(t, body.engine);
      const segments = segmentsOf(body);
      checkSyncLimits(segments);
      const source = body.source_lang === 'auto' ? null : lang(body.source_lang, 'source_lang');
      const target = lang(body.target_lang, 'target_lang');
      const ctx = await context(t);
      const glossary = await loadGlossary(db, t.organizationId, { glossaryId: body.glossary_id, inline: body.glossary, source, target });
      const controller = abortOnDisconnect(reply);
      const started = Date.now();
      const out = await translateSegments(rt, ctx, {
        organizationId: t.organizationId,
        segments,
        source,
        target,
        engine,
        model: body.model,
        format: body.format,
        protect: body.protect,
        glossary,
        glossaryMode: body.glossary_mode,
        style: styleOf(ctx.settings, body),
        beamSize: body.options.beam_size,
        alternatives: body.options.alternatives,
        useCache: body.options.use_cache,
        saveToTm: body.options.save_to_tm,
        priority: priorityFor(t),
        signal: controller.signal,
        usage: { source: t.source, userId: t.userId, apiKeyId: t.apiKeyId, idempotencyPrefix: idempotencyKey(request, 'tr') },
      });
      return {
        object: 'translation' as const,
        source_lang: source?.code ?? null,
        target_lang: target.code,
        engine: out.primary?.engine ?? null,
        model: out.primary?.model ?? null,
        model_version: out.primary?.version ?? null,
        results: out.results,
        usage: out.usage,
        timings: { total_ms: Date.now() - started, queue_ms: out.queueMs },
      };
    },
  );

  app.post(
    '/ai/translate',
    {
      schema: {
        tags: aiTags,
        summary: 'Context-aware LLM translation with glossary, translation memory, style guide and neighbouring segments',
        body: aiTranslateRequest,
        response: { 200: translateResponse },
      },
    },
    async (request, reply) => {
      const t = await requireTenant(request, 'ai_translation:use', { allowApiKey: true });
      const body = request.body;
      const segments = segmentsOf(body);
      checkSyncLimits(segments);
      const source = body.source_lang === 'auto' ? null : lang(body.source_lang, 'source_lang');
      const target = lang(body.target_lang, 'target_lang');
      const ctx = await context(t);
      const glossary = await loadGlossary(db, t.organizationId, { glossaryId: body.glossary_id, inline: body.glossary, source, target });
      const controller = abortOnDisconnect(reply);
      const started = Date.now();
      const out = await translateSegments(rt, ctx, {
        organizationId: t.organizationId,
        segments: segments.map((s, i) => ({
          ...s,
          previous: body.use_neighbors ? segments[i - 1]?.text : undefined,
          next: body.use_neighbors ? segments[i + 1]?.text : undefined,
        })),
        source,
        target,
        engine: 'llm',
        model: body.model,
        format: body.format,
        protect: body.protect,
        glossary,
        glossaryMode: body.glossary_mode,
        style: styleOf(ctx.settings, body),
        documentContext: body.context,
        tm: { enabled: body.tm.enabled, minScore: body.tm.min_score, maxMatches: body.tm.max_matches },
        alternatives: body.options.alternatives,
        useCache: false,
        saveToTm: body.options.save_to_tm,
        priority: priorityFor(t),
        signal: controller.signal,
        usage: { source: t.source, userId: t.userId, apiKeyId: t.apiKeyId, idempotencyPrefix: idempotencyKey(request, 'aitr') },
      });
      return {
        object: 'translation' as const,
        source_lang: source?.code ?? null,
        target_lang: target.code,
        engine: out.primary?.engine ?? null,
        model: out.primary?.model ?? null,
        model_version: out.primary?.version ?? null,
        results: out.results,
        usage: out.usage,
        timings: { total_ms: Date.now() - started, queue_ms: out.queueMs },
      };
    },
  );

  // ------------------------------------------------------------ batch jobs

  const enqueue = (jobId: string, t: TenantContext, retry = false) =>
    deps.queues.translation.add(
      'translate',
      { jobId },
      {
        jobId: retry ? `${jobId}-r${Date.now()}` : jobId,
        priority: t.source === 'API' ? 2 : 1,
        attempts: 4,
        backoff: { type: 'exponential', delay: 30_000 },
      },
    );

  app.post(
    '/translate/batch',
    {
      bodyLimit: 32 * 1024 * 1024,
      schema: {
        tags,
        summary: 'Create an asynchronous translation job (one or more target languages). Returns 202 with the job.',
        body: batchTranslateRequest,
        response: { 202: translationJobDto, 200: translationJobDto },
      },
    },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const body = request.body;
      const engine = effectiveEngine(t, body.engine);
      const source = body.source_lang === 'auto' ? null : lang(body.source_lang, 'source_lang');
      const targets = (body.target_langs ?? [body.target_lang!]).map((c, i) => lang(c, `target_langs[${i}]`));
      const ctx = await context(t);
      // A stored glossary is for one language pair: it applies to the matching targets only.
      const glossaryByTarget: Record<string, GlossaryTermSpec[]> = {};
      let glossaryError: unknown = null;
      let matched = 0;
      for (const target of targets) {
        try {
          glossaryByTarget[target.code] = await loadGlossary(db, t.organizationId, { glossaryId: body.glossary_id, inline: body.glossary, source, target });
          matched++;
        } catch (err) {
          if (!body.glossary_id || (err as { code?: string }).code !== 'BAD_REQUEST') throw err;
          glossaryError = err;
          glossaryByTarget[target.code] = await loadGlossary(db, t.organizationId, { inline: body.glossary, source, target });
        }
      }
      if (glossaryError && matched === 0) throw glossaryError;
      const options: JobOptions = {
        format: body.format as TextFormat,
        protect: body.protect as ProtectionOptions,
        glossary: [],
        glossaryByTarget,
        glossaryMode: body.glossary_mode,
        style: styleOf(ctx.settings, body),
        documentContext: body.context,
        beamSize: body.options.beam_size,
        useCache: body.options.use_cache,
        saveToTm: body.options.save_to_tm,
        tm: { enabled: true, minScore: 0.75, maxMatches: 3 },
      };
      const { job, created } = await createTranslationJob(
        rt,
        ctx,
        {
          organizationId: t.organizationId,
          userId: t.userId,
          apiKeyId: t.apiKeyId,
          source: t.source,
          engine,
          model: body.model ?? null,
          sourceLang: source,
          targets,
          segments: body.segments,
          options,
          externalId: body.external_id ?? null,
          idempotencyKey: clientIdempotencyKey(request),
          callbackUrl: body.callback_url ?? null,
          callbackSecret: body.callback_secret ?? null,
        },
        { maxSegments: env.TRANSLATE_JOB_MAX_SEGMENTS, maxUnits: env.TRANSLATE_JOB_MAX_UNITS },
      );
      if (created) await enqueue(job.id, t);
      reply.status(created ? 202 : 200);
      return jobDto(job, ctx.settings.webhookUrl);
    },
  );

  async function findJob(t: TenantContext, id: string) {
    const job = await db.translationJob.findFirst({
      where: { id, organizationId: t.organizationId, ...(t.apiKeyId ? { apiKeyId: t.apiKeyId } : {}) },
    });
    if (!job) throw notFound('Job');
    return job;
  }

  const webhookUrlOf = async (orgId: string) =>
    (await db.translationSettings.findUnique({ where: { organizationId: orgId }, select: { webhookUrl: true } }))?.webhookUrl ?? null;

  const jobIdParams = z.object({ id: z.uuid() });

  app.get(
    '/jobs',
    {
      schema: {
        tags,
        summary: 'List translation jobs (API keys see the jobs they created)',
        querystring: jobListQuery,
        response: { 200: z.object({ data: z.array(translationJobDto), next_cursor: z.string().nullable() }) },
      },
    },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const q = request.query;
      const cursor = decodeCursor<{ c: string; id: string }>(q.cursor);
      const where: Prisma.TranslationJobWhereInput = {
        organizationId: t.organizationId,
        ...(t.apiKeyId ? { apiKeyId: t.apiKeyId } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(cursor ? { OR: [{ createdAt: { lt: new Date(cursor.c) } }, { createdAt: new Date(cursor.c), id: { lt: cursor.id } }] } : {}),
      };
      const rows = await db.translationJob.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1 });
      const page = pageOf(rows, q.limit, (last) => ({ c: last.createdAt.toISOString(), id: last.id }));
      const webhookUrl = await webhookUrlOf(t.organizationId);
      return { data: page.data.map((j) => jobDto(j, webhookUrl)), next_cursor: page.nextCursor };
    },
  );

  app.get(
    '/jobs/:id',
    { schema: { tags, summary: 'Get a translation job with progress', params: jobIdParams, response: { 200: translationJobDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const job = await findJob(t, request.params.id);
      return jobDto(job, await webhookUrlOf(t.organizationId));
    },
  );

  app.get(
    '/jobs/:id/results',
    {
      schema: {
        tags,
        summary: 'Segment results of a job (paged, ordered by segment position)',
        params: jobIdParams,
        querystring: jobResultsQuery,
        response: { 200: jobResultsResponse },
      },
    },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const job = await findJob(t, request.params.id);
      const q = request.query;
      if (job.purgedAt) throw new AppError('NOT_FOUND', 'The job results were removed by the retention policy');
      const target = q.target_lang ? lang(q.target_lang, 'target_lang').code : undefined;
      const cursor = decodeCursor<{ p: number; l: string }>(q.cursor);
      const rows = await db.translationUnit.findMany({
        where: {
          jobId: job.id,
          ...(target ? { targetLang: target } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(cursor
            ? { OR: [{ segment: { position: { gt: cursor.p } } }, { segment: { position: cursor.p }, targetLang: { gt: cursor.l } }] }
            : {}),
        },
        include: { segment: true },
        orderBy: [{ segment: { position: 'asc' } }, { targetLang: 'asc' }],
        take: q.limit + 1,
      });
      const page = pageOf(rows, q.limit, (last) => ({ p: last.segment.position, l: last.targetLang }));
      return {
        job_id: job.id,
        external_id: job.externalId,
        status: job.status,
        data: page.data.map((u) => unitResult(u, q.include_source)),
        next_cursor: page.nextCursor,
      };
    },
  );

  app.get(
    '/jobs/:id/events',
    { schema: { tags, summary: 'Server-Sent Events: "progress" while the job runs, then "done"', params: jobIdParams } },
    async (request, reply) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      let job = await findJob(t, request.params.id);
      const webhookUrl = await webhookUrlOf(t.organizationId);
      const sse = new SseStream(request, reply);
      const deadline = Date.now() + 30 * 60_000;
      let last = '';
      for (;;) {
        const dto = jobDto(job, webhookUrl);
        const key = JSON.stringify([dto.status, dto.progress]);
        if (key !== last) {
          sse.event('progress', dto);
          last = key;
        }
        if ((TERMINAL_JOB_STATUSES as readonly string[]).includes(job.status)) {
          sse.event('done', dto);
          break;
        }
        if (sse.isClosed || Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 1000));
        const next = await db.translationJob.findUnique({ where: { id: job.id } });
        if (!next) break;
        job = next;
      }
      sse.end();
    },
  );

  app.post(
    '/jobs/:id/cancel',
    { schema: { tags, summary: 'Cancel a queued or running job; finished segments are kept', params: jobIdParams, response: { 200: translationJobDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const job = await findJob(t, request.params.id);
      const updated = await cancelTranslationJob(rt, t.organizationId, job.id);
      await deps.queues.translation.remove(job.id).catch(() => undefined);
      return jobDto(updated, await webhookUrlOf(t.organizationId));
    },
  );

  app.post(
    '/jobs/:id/retry',
    { schema: { tags, summary: 'Retry the failed and cancelled segments of a finished job', params: jobIdParams, response: { 200: translationJobDto } } },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const job = await findJob(t, request.params.id);
      if (job.engine !== 'mt') effectiveEngine(t, job.engine as EngineChoice);
      const updated = await retryTranslationJob(rt, t.organizationId, job.id);
      await enqueue(job.id, t, true);
      return jobDto(updated, await webhookUrlOf(t.organizationId));
    },
  );

  // ------------------------------------------------------------ languages & detection

  app.get(
    '/languages',
    {
      schema: {
        tags,
        summary: 'Languages, engines (MT models and LLMs) and, for ?source=&target=, the engines that would serve that pair',
        querystring: languagesQuery,
        response: { 200: languagesResponse },
      },
    },
    async (request) => {
      const t = await requireTenant(request, 'translation:use', { allowApiKey: true });
      const q = request.query;
      const ctx = await context(t);
      const allowLlm = t.permissions.has('ai_translation:use');
      const engines = ctx.engines.filter((e) => (allowLlm || e.type === 'MT') && (!q.engine || q.engine === 'auto' || e.type === (q.engine === 'mt' ? 'MT' : 'LLM')));
      const codes = new Set<string>();
      for (const e of engines) if (e.available) for (const l of e.languages) codes.add(l);
      const languages = [...codes].map((code) => ({ code, name: languageName(code) })).sort((a, b) => a.name.localeCompare(b.name));
      let pair = null;
      if (q.source && q.target) {
        const source = lang(q.source, 'source');
        const target = lang(q.target, 'target');
        const engine = q.engine ? effectiveEngine(t, q.engine) : allowLlm ? 'auto' : 'mt';
        let candidates: ReturnType<typeof resolveCandidates> = [];
        try {
          candidates = resolveCandidates(ctx, { source, target, engine });
        } catch {
          candidates = [];
        }
        pair = {
          source: source.code,
          target: target.code,
          available: candidates.length > 0,
          candidates: candidates.map((c) => ({
            engine: c.engine.type === 'MT' ? ('mt' as const) : ('llm' as const),
            model: c.engine.id,
            family: c.engine.family,
            via: c.via === 'route' ? ('route' as const) : ('auto' as const),
            route_id: c.routeId,
            source_code: c.sourceCode,
            target_code: c.targetCode,
          })),
        };
      }
      return { languages, engines: engines.map(engineDto), pair };
    },
  );

  app.post(
    '/detect',
    { schema: { tags, summary: 'Detect the language of texts', body: detectRequest, response: { 200: detectResponse } } },
    async (request) => {
      await requireTenant(request, 'translation:use', { allowApiKey: true });
      if (!rt.mt) throw new AppError('TRANSLATION_SERVICE_UNAVAILABLE', 'Language detection needs the translation service');
      const results = await rt.mt.detect(request.body.texts);
      return {
        results: results.map((r) => {
          const code = r.language ? (tryCode(r.language) ?? r.language) : null;
          return { language: code, name: code ? languageName(code) : null, confidence: Math.round(r.confidence * 1000) / 1000 };
        }),
      };
    },
  );

  // ------------------------------------------------------------ AI tasks on existing translations

  async function taskInput(
    t: TenantContext,
    body: {
      source_lang: string;
      target_lang: string;
      model?: string;
      glossary_id?: string;
      glossary?: Array<{ source: string; target: string; do_not_translate: boolean; case_sensitive: boolean }>;
      format: TextFormat;
      protect: ProtectionOptions;
      domain?: string;
      formality?: Formality;
      style_guide?: string;
      instructions?: string;
    },
    signal: AbortSignal,
    request: FastifyRequest,
    prefix: string,
  ) {
    const source = lang(body.source_lang, 'source_lang');
    const target = lang(body.target_lang, 'target_lang');
    const ctx = await context(t);
    const glossary = await loadGlossary(db, t.organizationId, { glossaryId: body.glossary_id, inline: body.glossary, source, target });
    const input: AiTaskInput = {
      organizationId: t.organizationId,
      source,
      target,
      model: body.model,
      glossary,
      format: body.format,
      protect: body.protect,
      style: styleOf(ctx.settings, body),
      priority: priorityFor(t),
      signal,
      usage: { source: t.source, userId: t.userId, apiKeyId: t.apiKeyId, idempotencyKey: idempotencyKey(request, prefix) },
    };
    return { ctx, input };
  }

  const uniqueIds = (segments: Array<{ id: string }>) => {
    const seen = new Set<string>();
    for (const s of segments) {
      if (seen.has(s.id)) throw new AppError('BAD_REQUEST', `Duplicate segment id "${s.id}"`);
      seen.add(s.id);
    }
  };

  app.post(
    '/ai/post-edit',
    { schema: { tags: aiTags, summary: 'Post-edit machine translations with an LLM (markup validated)', body: postEditRequest, response: { 200: postEditResponse } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'ai_translation:use', { allowApiKey: true });
      uniqueIds(request.body.segments);
      const controller = abortOnDisconnect(reply);
      const { ctx, input } = await taskInput(t, request.body, controller.signal, request, 'pe');
      return postEdit(rt, ctx, input, request.body.segments);
    },
  );

  app.post(
    '/ai/proofread',
    { schema: { tags: aiTags, summary: 'Proofread translations: categorized issues and a corrected version', body: proofreadRequest, response: { 200: proofreadResponse } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'ai_translation:use', { allowApiKey: true });
      uniqueIds(request.body.segments);
      const controller = abortOnDisconnect(reply);
      const { ctx, input } = await taskInput(t, request.body, controller.signal, request, 'pr');
      return proofread(rt, ctx, input, request.body.segments);
    },
  );

  app.post(
    '/ai/qa',
    {
      schema: {
        tags: aiTags,
        summary: 'Translation QA: deterministic checks (tags, numbers, glossary, length, …) and an optional LLM quality review',
        body: qaRequest,
        response: { 200: qaResponse },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const t = await requireTenant(request, body.llm_review ? 'ai_translation:use' : 'translation:use', { allowApiKey: true });
      uniqueIds(body.segments);
      const controller = abortOnDisconnect(reply);
      const { ctx, input } = await taskInput(t, body, controller.signal, request, 'qa');
      return qualityCheck(
        rt,
        ctx,
        { ...input, checks: body.checks, maxLengthRatio: body.max_length_ratio, maxLength: body.max_length, llmReview: body.llm_review },
        body.segments,
      );
    },
  );

  app.post(
    '/ai/terminology',
    { schema: { tags: aiTags, summary: 'Extract key terms (with translations when target_lang is given)', body: terminologyRequest, response: { 200: terminologyResponse } } },
    async (request, reply) => {
      const t = await requireTenant(request, 'ai_translation:use', { allowApiKey: true });
      const body = request.body;
      const controller = abortOnDisconnect(reply);
      const ctx = await context(t);
      return extractTerminology(rt, ctx, {
        organizationId: t.organizationId,
        source: lang(body.source_lang, 'source_lang'),
        target: body.target_lang ? lang(body.target_lang, 'target_lang') : null,
        texts: body.texts,
        maxTerms: body.max_terms,
        domain: body.domain,
        model: body.model,
        priority: priorityFor(t),
        signal: controller.signal,
        usage: { source: t.source, userId: t.userId, apiKeyId: t.apiKeyId, idempotencyKey: idempotencyKey(request, 'term') },
      });
    },
  );

};

function tryCode(raw: string): string | null {
  try {
    return normalizeLanguage(raw).code;
  } catch {
    return null;
  }
}
