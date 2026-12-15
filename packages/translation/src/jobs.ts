import { InferenceError, PRIORITY, UnsafeUrlError, assertSafePublicUrl } from '@xy/ai-core';
import { encryptSecret } from '@xy/authentication';
import type { Prisma, TranslationJob, TranslationJobSegment, TranslationUnit } from '@xy/database';
import {
  TERMINAL_JOB_STATUSES,
  type EngineChoice,
  type ProtectionOptions,
  type RequestSource,
  type TextFormat,
  type TranslationJobDto,
  type TranslationJobStatus,
  type ValidationResult,
} from '@xy/shared';
import { resolveCandidates, supportsTarget, type EngineContext, loadEngineContext } from './engines';
import { normalizeLanguage, type NormalizedLanguage } from './languages';
import { translateSegments, type SegmentIn } from './pipeline';
import type { PromptStyle } from './prompts';
import type { GlossaryTermSpec } from './protect';
import type { TranslationRuntime } from './runtime';
import { countCharacters, countWords } from './segments';

/**
 * Batch translation jobs. A job is stored as segments × target languages = units in Postgres;
 * the BullMQ job only carries the id. The runner processes PENDING units in chunks, so a
 * crashed or retried run resumes where it stopped (partial recovery), and units failing for
 * engine reasons are retried on later runs, up to MAX_UNIT_ATTEMPTS.
 */

export const MAX_UNIT_ATTEMPTS = 3;

/** Errors worth retrying later: the engine was down or overloaded, not the segment invalid. */
const RETRYABLE_CODES = new Set([
  'TRANSLATION_SERVICE_UNAVAILABLE',
  'MODEL_UNAVAILABLE',
  'PROVIDER_ERROR',
  'PROVIDER_TIMEOUT',
  'SERVICE_UNAVAILABLE',
  'QUEUE_FULL',
  'QUEUE_TIMEOUT',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
]);

export interface JobOptions {
  format: TextFormat;
  protect: ProtectionOptions;
  glossary: GlossaryTermSpec[];
  /** Per target language (a stored glossary belongs to one pair); falls back to `glossary`. */
  glossaryByTarget?: Record<string, GlossaryTermSpec[]>;
  glossaryMode: 'enforce' | 'check';
  style: PromptStyle;
  documentContext?: string;
  beamSize?: number;
  useCache: boolean;
  saveToTm: boolean;
  tm: { enabled: boolean; minScore: number; maxMatches: number };
}

export interface CreateJobInput {
  organizationId: string;
  userId: string | null;
  apiKeyId: string | null;
  source: RequestSource;
  engine: EngineChoice;
  model: string | null;
  sourceLang: NormalizedLanguage | null;
  targets: NormalizedLanguage[];
  segments: Array<{ id: string; text: string }>;
  options: JobOptions;
  externalId: string | null;
  idempotencyKey: string | null;
  callbackUrl: string | null;
  callbackSecret: string | null;
}

export interface JobLimits {
  maxSegments: number;
  maxUnits: number;
}

/**
 * Validates and stores a job (segments and units). Returns the existing job for a repeated
 * idempotency key. The caller enqueues it.
 */
export async function createTranslationJob(
  rt: TranslationRuntime,
  ctx: EngineContext,
  input: CreateJobInput,
  limits: JobLimits,
): Promise<{ job: TranslationJob; created: boolean }> {
  const { db } = rt;
  if (input.idempotencyKey) {
    const existing = await db.translationJob.findUnique({
      where: { organizationId_idempotencyKey: { organizationId: input.organizationId, idempotencyKey: input.idempotencyKey } },
    });
    if (existing) return { job: existing, created: false };
  }

  const targets = [...new Map(input.targets.map((t) => [t.code, t])).values()];
  if (input.segments.length > limits.maxSegments) {
    throw new InferenceError('PAYLOAD_TOO_LARGE', `A job can have at most ${limits.maxSegments} segments`);
  }
  if (input.segments.length * targets.length > limits.maxUnits) {
    throw new InferenceError('PAYLOAD_TOO_LARGE', `segments × target languages may be at most ${limits.maxUnits} per job`);
  }
  const ids = new Set<string>();
  for (const s of input.segments) {
    if (ids.has(s.id)) throw new InferenceError('BAD_REQUEST', `Duplicate segment id "${s.id}"`);
    ids.add(s.id);
  }

  // Fail fast on pairs nothing can translate (detected sources are checked per segment later).
  for (const target of targets) {
    if (input.sourceLang) {
      const c = resolveCandidates(ctx, { source: input.sourceLang, target, engine: input.engine, model: input.model });
      if (c.length === 0) {
        throw new InferenceError('UNSUPPORTED_LANGUAGE_PAIR', `No available engine translates ${input.sourceLang.name} (${input.sourceLang.code}) to ${target.name} (${target.code})`);
      }
    } else if (!ctx.engines.some((e) => e.available && supportsTarget(e, target) && (input.engine === 'auto' || e.type === (input.engine === 'mt' ? 'MT' : 'LLM')))) {
      throw new InferenceError('UNSUPPORTED_LANGUAGE', `No available ${input.engine === 'auto' ? '' : `${input.engine.toUpperCase()} `}engine translates into ${target.name} (${target.code})`);
    }
  }
  if (!input.sourceLang && !rt.mt) {
    throw new InferenceError('BAD_REQUEST', 'Automatic source language detection needs the translation service; send source_lang');
  }

  let encryptedCallbackSecret: string | null = null;
  if (input.callbackUrl) {
    if (!rt.allowPrivateWebhooks) {
      try {
        const url = assertSafePublicUrl(input.callbackUrl);
        if (url.protocol !== 'https:') throw new UnsafeUrlError('callback_url must use https');
      } catch (err) {
        throw new InferenceError('BAD_REQUEST', `callback_url: ${(err as Error).message}`);
      }
    }
    if (input.callbackSecret) encryptedCallbackSecret = encryptSecret(input.callbackSecret, rt.keyring);
    else if (!ctx.settings.encryptedWebhookSecret) {
      throw new InferenceError('BAD_REQUEST', 'callback_secret is required (or set a webhook signing secret in the organization translation settings)');
    }
  }

  const characters = input.segments.reduce((n, s) => n + countCharacters(s.text), 0);
  const words = input.segments.reduce((n, s) => n + countWords(s.text), 0);
  const hasCallback = !!(input.callbackUrl ?? ctx.settings.webhookUrl);

  try {
    const job = await db.$transaction(
      async (tx) => {
        const job = await tx.translationJob.create({
          data: {
            organizationId: input.organizationId,
            createdByUserId: input.userId,
            apiKeyId: input.apiKeyId,
            source: input.source,
            engine: input.engine,
            model: input.model,
            sourceLang: input.sourceLang?.code ?? null,
            targetLangs: targets.map((t) => t.code),
            options: input.options as unknown as Prisma.InputJsonValue,
            externalId: input.externalId,
            idempotencyKey: input.idempotencyKey,
            totalUnits: input.segments.length * targets.length,
            segmentCount: input.segments.length,
            sourceCharacters: characters,
            sourceWords: words,
            callbackUrl: input.callbackUrl,
            encryptedCallbackSecret,
            callbackStatus: hasCallback ? 'PENDING' : null,
          },
        });
        for (let i = 0; i < input.segments.length; i += 2000) {
          const rows = await tx.translationJobSegment.createManyAndReturn({
            data: input.segments.slice(i, i + 2000).map((s, k) => ({ jobId: job.id, segmentId: s.id, position: i + k, text: s.text })),
            select: { id: true },
          });
          const units = rows.flatMap((r) => targets.map((t) => ({ jobId: job.id, segmentRowId: r.id, targetLang: t.code })));
          for (let u = 0; u < units.length; u += 5000) await tx.translationUnit.createMany({ data: units.slice(u, u + 5000) });
        }
        return job;
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    return { job, created: true };
  } catch (err) {
    // A concurrent request with the same idempotency key won the race.
    if (input.idempotencyKey && (err as { code?: string }).code === 'P2002') {
      const existing = await db.translationJob.findUnique({
        where: { organizationId_idempotencyKey: { organizationId: input.organizationId, idempotencyKey: input.idempotencyKey } },
      });
      if (existing) return { job: existing, created: false };
    }
    throw err;
  }
}

export function jobOptionsOf(job: Pick<TranslationJob, 'options'>): JobOptions {
  const o = (job.options ?? {}) as Partial<JobOptions>;
  return {
    format: o.format ?? 'auto',
    protect: o.protect ?? { tags: true, placeholders: true, urls: true, emails: true, escapes: true, numbers: false, terms: [] },
    glossary: o.glossary ?? [],
    glossaryByTarget: o.glossaryByTarget,
    glossaryMode: o.glossaryMode ?? 'enforce',
    style: o.style ?? {},
    documentContext: o.documentContext,
    beamSize: o.beamSize,
    useCache: o.useCache ?? true,
    saveToTm: o.saveToTm ?? false,
    tm: o.tm ?? { enabled: true, minScore: 0.75, maxMatches: 3 },
  };
}

// ---------------------------------------------------------------- counters & DTO

export async function refreshJobCounts(rt: TranslationRuntime, jobId: string) {
  const rows = await rt.db.translationUnit.groupBy({ by: ['status', 'cached'], where: { jobId }, _count: { _all: true } });
  let done = 0;
  let failed = 0;
  let cached = 0;
  for (const r of rows) {
    if (r.status === 'DONE') {
      done += r._count._all;
      if (r.cached) cached += r._count._all;
    }
    if (r.status === 'FAILED') failed += r._count._all;
  }
  return rt.db.translationJob.update({ where: { id: jobId }, data: { doneUnits: done, failedUnits: failed, cachedUnits: cached } });
}

export function jobDto(job: TranslationJob, callbackUrl?: string | null): TranslationJobDto {
  const finished = job.doneUnits + job.failedUnits;
  const url = job.callbackUrl ?? callbackUrl ?? null;
  return {
    id: job.id,
    object: 'translation.job',
    status: job.status,
    engine: job.engine as EngineChoice,
    model: job.model,
    source_lang: job.sourceLang,
    target_langs: job.targetLangs,
    external_id: job.externalId,
    source: job.source,
    segment_count: job.segmentCount,
    source_characters: job.sourceCharacters,
    source_words: job.sourceWords,
    progress: {
      total_units: job.totalUnits,
      done_units: job.doneUnits,
      failed_units: job.failedUnits,
      cached_units: job.cachedUnits,
      pending_units: Math.max(0, job.totalUnits - finished),
      percent: job.totalUnits ? Math.round((finished / job.totalUnits) * 1000) / 10 : 100,
    },
    callback: url && job.callbackStatus ? { url, status: job.callbackStatus, attempts: job.callbackAttempts, last_error: job.callbackError } : null,
    error: job.errorCode ? { code: job.errorCode, message: job.errorMessage ?? '' } : null,
    purged: job.purgedAt !== null,
    created_at: job.createdAt.toISOString(),
    started_at: job.startedAt?.toISOString() ?? null,
    finished_at: job.finishedAt?.toISOString() ?? null,
    results_url: `/v1/jobs/${job.id}/results`,
  };
}

// ---------------------------------------------------------------- cancel & retry

/** Cancels a queued or running job. A running worker notices within a few seconds. */
export async function cancelTranslationJob(rt: TranslationRuntime, organizationId: string, jobId: string): Promise<TranslationJob> {
  const { db } = rt;
  const job = await db.translationJob.findFirst({ where: { id: jobId, organizationId } });
  if (!job) throw new InferenceError('NOT_FOUND', 'Job not found');
  if ((TERMINAL_JOB_STATUSES as readonly string[]).includes(job.status)) {
    throw new InferenceError('CONFLICT', `The job is already ${job.status.toLowerCase()}`);
  }
  const res = await db.translationJob.updateMany({
    where: { id: jobId, status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'CANCELLED', finishedAt: new Date() },
  });
  if (res.count === 0) return db.translationJob.findUniqueOrThrow({ where: { id: jobId } });
  if (job.status === 'QUEUED') {
    await db.translationUnit.updateMany({ where: { jobId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await refreshJobCounts(rt, jobId);
  }
  return db.translationJob.findUniqueOrThrow({ where: { id: jobId } });
}

/** Puts failed (and cancelled) units back to PENDING. The caller enqueues the job again. */
export async function retryTranslationJob(rt: TranslationRuntime, organizationId: string, jobId: string): Promise<TranslationJob> {
  const { db } = rt;
  const job = await db.translationJob.findFirst({ where: { id: jobId, organizationId } });
  if (!job) throw new InferenceError('NOT_FOUND', 'Job not found');
  if (job.purgedAt) throw new InferenceError('CONFLICT', 'The job data was removed by the retention policy');
  if (!(['PARTIAL', 'FAILED', 'CANCELLED'] as TranslationJobStatus[]).includes(job.status)) {
    throw new InferenceError('CONFLICT', 'Only finished jobs with failed or cancelled segments can be retried');
  }
  const reset = await db.translationUnit.updateMany({
    where: { jobId, status: { in: ['FAILED', 'CANCELLED'] } },
    data: { status: 'PENDING', attempts: 0, errorCode: null, errorMessage: null, validation: undefined },
  });
  if (reset.count === 0) throw new InferenceError('CONFLICT', 'The job has no failed segments');
  const settings = await db.translationSettings.findUnique({ where: { organizationId }, select: { webhookUrl: true } });
  await db.translationJob.update({
    where: { id: jobId },
    data: {
      status: 'QUEUED',
      finishedAt: null,
      errorCode: null,
      errorMessage: null,
      callbackStatus: job.callbackUrl || settings?.webhookUrl ? 'PENDING' : null,
      callbackAttempts: 0,
      callbackError: null,
    },
  });
  return refreshJobCounts(rt, jobId);
}

// ---------------------------------------------------------------- runner

export interface RunJobOptions {
  defaultChatAlias: string;
  /** The last BullMQ attempt: units still pending for engine reasons are failed. */
  finalAttempt: boolean;
  /** How often the runner checks for cancellation. */
  cancelPollMs?: number;
  log?: { info(obj: object, msg?: string): void; warn(obj: object, msg?: string): void };
}

export interface RunJobResult {
  status: TranslationJobStatus | 'RETRY' | 'SKIPPED';
  /** True when the job finished and a callback should be delivered. */
  notify: boolean;
}

type UnitWithSegment = TranslationUnit & { segment: TranslationJobSegment };

const errorOf = (err: unknown) =>
  err instanceof InferenceError ? err : new InferenceError('INTERNAL_ERROR', (err as Error)?.message ?? 'Translation failed');

export async function runTranslationJob(rt: TranslationRuntime, jobId: string, opts: RunJobOptions): Promise<RunJobResult> {
  const { db } = rt;
  const job = await db.translationJob.findUnique({ where: { id: jobId } });
  if (!job || job.purgedAt) return { status: 'SKIPPED', notify: false };
  if ((TERMINAL_JOB_STATUSES as readonly string[]).includes(job.status)) return { status: 'SKIPPED', notify: false };

  const started = await db.translationJob.updateMany({
    where: { id: jobId, status: { in: ['QUEUED', 'RUNNING'] } },
    data: { status: 'RUNNING', startedAt: job.startedAt ?? new Date() },
  });
  if (started.count === 0) return { status: 'SKIPPED', notify: false };

  const controller = new AbortController();
  let ticks = 0;
  const pollMs = opts.cancelPollMs ?? 2000;
  const poll = setInterval(() => {
    ticks++;
    db.translationJob
      .findUnique({ where: { id: jobId }, select: { status: true } })
      .then(async (j) => {
        if (!j || j.status === 'CANCELLED') controller.abort(new Error('cancelled'));
        // Heartbeat: a long chunk must not look stale to the cleanup's recovery.
        else if ((ticks * pollMs) % 60_000 < pollMs) await db.translationJob.updateMany({ where: { id: jobId, status: 'RUNNING' }, data: { updatedAt: new Date() } });
      })
      .catch(() => undefined);
  }, pollMs);

  let retryLater = false;
  let fatal: InferenceError | null = null;
  try {
    const ctx = await loadEngineContext(rt, job.organizationId, opts.defaultChatAlias);
    const options = jobOptionsOf(job);
    const source = job.sourceLang ? normalizeLanguage(job.sourceLang) : null;
    const llmish = job.engine === 'llm' || (job.engine === 'auto' && ctx.settings.defaultEngine === 'llm');
    const chunk = llmish ? Math.max(rt.limits.llmBatchSize * 2, 8) : Math.max(rt.limits.chunkSize * 4, 32);

    for (const targetCode of job.targetLangs) {
      const target = normalizeLanguage(targetCode);
      let after = -1;
      for (;;) {
        if (controller.signal.aborted) break;
        const units: UnitWithSegment[] = await db.translationUnit.findMany({
          where: { jobId, targetLang: targetCode, status: 'PENDING', segment: { position: { gt: after } } },
          include: { segment: true },
          orderBy: { segment: { position: 'asc' } },
          take: chunk,
        });
        if (units.length === 0) break;
        after = units.at(-1)!.segment.position;

        // Neighbouring segments give LLMs context.
        const positions = units.map((u) => u.segment.position);
        const neighbours = llmish
          ? await db.translationJobSegment.findMany({
              where: { jobId, position: { in: [...new Set(positions.flatMap((p) => [p - 1, p + 1]))] } },
              select: { position: true, text: true },
            })
          : [];
        const textAt = new Map(neighbours.map((n) => [n.position, n.text]));
        const segments: SegmentIn[] = units.map((u) => ({
          id: u.id,
          text: u.segment.text,
          previous: textAt.get(u.segment.position - 1),
          next: textAt.get(u.segment.position + 1),
        }));

        const t0 = Date.now();
        let outcome;
        try {
          outcome = await translateSegments(rt, ctx, {
            organizationId: job.organizationId,
            segments,
            source,
            target,
            engine: job.engine as EngineChoice,
            model: job.model,
            format: options.format,
            protect: options.protect,
            glossary: options.glossaryByTarget?.[targetCode] ?? options.glossary,
            glossaryMode: options.glossaryMode,
            style: options.style,
            documentContext: options.documentContext,
            tm: options.tm,
            beamSize: options.beamSize,
            alternatives: 0,
            useCache: options.useCache,
            saveToTm: options.saveToTm,
            priority: PRIORITY.TRANSLATION,
            signal: controller.signal,
            detected: units.map((u) => (u.segment.detectedLang ? { code: u.segment.detectedLang, confidence: 1 } : null)),
            usage: {
              source: job.source,
              userId: job.createdByUserId,
              apiKeyId: job.apiKeyId,
              idempotencyPrefix: `tjob:${job.id}:${units[0]!.id}:${units[0]!.attempts}`,
            },
          });
        } catch (err) {
          const e = errorOf(err);
          if (e.code === 'CANCELLED' || controller.signal.aborted) break;
          // The whole chunk failed (e.g. the detection service is down).
          const retryable = RETRYABLE_CODES.has(e.code);
          await db.$transaction(
            units.map((u) => {
              const attempts = u.attempts + 1;
              const giveUp = !retryable || attempts >= MAX_UNIT_ATTEMPTS || opts.finalAttempt;
              if (!giveUp) retryLater = true;
              return db.translationUnit.update({
                where: { id: u.id },
                data: { attempts, status: giveUp ? 'FAILED' : 'PENDING', errorCode: e.code, errorMessage: e.message.slice(0, 500) },
              });
            }),
          );
          await refreshJobCounts(rt, jobId);
          opts.log?.warn({ jobId, code: e.code, err: e.message }, 'translation chunk failed');
          continue;
        }

        const perUnitMs = Math.round((Date.now() - t0) / units.length);
        const detected = outcome.detections;
        const updates: Prisma.PrismaPromise<unknown>[] = [];
        units.forEach((u, i) => {
          const r = outcome.results[i]!;
          if (!source && detected[i] && !u.segment.detectedLang) {
            updates.push(db.translationJobSegment.update({ where: { id: u.segmentRowId }, data: { detectedLang: detected[i]!.code } }));
          }
          const attempts = u.attempts + 1;
          const base = {
            attempts,
            engine: r.engine === 'mt' ? ('MT' as const) : r.engine === 'llm' ? ('LLM' as const) : null,
            model: r.model,
            modelVersion: r.model_version,
            cached: r.cached,
            validation: r.validation as unknown as Prisma.InputJsonValue,
            durationMs: perUnitMs,
          };
          if (r.status === 'ok') {
            updates.push(db.translationUnit.update({ where: { id: u.id }, data: { ...base, status: 'DONE', translation: r.translation, errorCode: null, errorMessage: null } }));
            return;
          }
          const code = r.error?.code ?? 'TRANSLATION_FAILED';
          const engineFault = r.engine === null && RETRYABLE_CODES.has(code);
          const giveUp = !engineFault || attempts >= MAX_UNIT_ATTEMPTS || opts.finalAttempt;
          if (!giveUp) retryLater = true;
          updates.push(
            db.translationUnit.update({
              where: { id: u.id },
              data: { ...base, status: giveUp ? 'FAILED' : 'PENDING', translation: null, errorCode: code, errorMessage: r.error?.message.slice(0, 500) ?? null },
            }),
          );
        });
        await db.$transaction(updates);
        await refreshJobCounts(rt, jobId);
      }
      if (controller.signal.aborted) break;
    }
  } catch (err) {
    fatal = errorOf(err);
  } finally {
    clearInterval(poll);
  }

  // Cancelled while running.
  const current = await db.translationJob.findUniqueOrThrow({ where: { id: jobId } });
  if (current.status === 'CANCELLED' || controller.signal.aborted) {
    await db.translationUnit.updateMany({ where: { jobId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await refreshJobCounts(rt, jobId);
    return { status: 'CANCELLED', notify: current.callbackStatus === 'PENDING' };
  }

  if (fatal) {
    if (!opts.finalAttempt && RETRYABLE_CODES.has(fatal.code)) return { status: 'RETRY', notify: false };
    await db.translationUnit.updateMany({ where: { jobId, status: 'PENDING' }, data: { status: 'FAILED', errorCode: fatal.code, errorMessage: fatal.message.slice(0, 500) } });
  } else if (retryLater && !opts.finalAttempt) {
    const pending = await db.translationUnit.count({ where: { jobId, status: 'PENDING' } });
    if (pending > 0) return { status: 'RETRY', notify: false };
  } else if (opts.finalAttempt) {
    await db.translationUnit.updateMany({ where: { jobId, status: 'PENDING' }, data: { status: 'FAILED', errorCode: 'TRANSLATION_FAILED', errorMessage: 'Retries exhausted' } });
  }

  return finalizeJob(rt, jobId, fatal);
}

async function finalizeJob(rt: TranslationRuntime, jobId: string, fatal: InferenceError | null): Promise<RunJobResult> {
  const job = await refreshJobCounts(rt, jobId);
  let status: TranslationJobStatus;
  if (job.doneUnits === job.totalUnits) status = 'COMPLETED';
  else if (job.doneUnits > 0) status = 'PARTIAL';
  else status = 'FAILED';
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  if (status !== 'COMPLETED') {
    if (fatal) {
      errorCode = fatal.code;
      errorMessage = fatal.message;
    } else {
      const first = await rt.db.translationUnit.findFirst({ where: { jobId, status: 'FAILED' }, select: { errorCode: true, errorMessage: true } });
      errorCode = status === 'FAILED' ? (first?.errorCode ?? 'TRANSLATION_FAILED') : 'PARTIAL_FAILURE';
      errorMessage =
        status === 'FAILED'
          ? (first?.errorMessage ?? 'Every segment failed')
          : `${job.failedUnits} of ${job.totalUnits} segment translations failed${first?.errorMessage ? ` (first error: ${first.errorMessage})` : ''}`;
    }
  }
  const res = await rt.db.translationJob.updateMany({
    where: { id: jobId, status: 'RUNNING' },
    data: { status, finishedAt: new Date(), errorCode, errorMessage: errorMessage?.slice(0, 1000) ?? null },
  });
  if (res.count === 0) {
    const now = await rt.db.translationJob.findUniqueOrThrow({ where: { id: jobId } });
    return { status: now.status, notify: false };
  }
  return { status, notify: job.callbackStatus === 'PENDING' };
}

/** Unit rows → the public results shape. */
export function unitResult(u: UnitWithSegment, includeSource: boolean) {
  return {
    segment_id: u.segment.segmentId,
    position: u.segment.position,
    target_lang: u.targetLang,
    status: u.status,
    translation: u.translation,
    ...(includeSource ? { source_text: u.segment.text } : {}),
    detected_source_lang: u.segment.detectedLang,
    engine: u.engine === 'MT' ? ('mt' as const) : u.engine === 'LLM' ? ('llm' as const) : null,
    model: u.model,
    model_version: u.modelVersion,
    cached: u.cached,
    attempts: u.attempts,
    validation: (u.validation as ValidationResult | null) ?? null,
    error: u.errorCode ? { code: u.errorCode, message: u.errorMessage ?? '' } : null,
  };
}
