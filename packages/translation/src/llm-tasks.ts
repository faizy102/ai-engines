import { GenerationFailure, InferenceError, type ChatMessage, type InferenceTarget, type ResponseFormat } from '@xy/ai-core';
import { recordUsage } from '@xy/platform';
import type {
  PostEditResponse,
  ProofreadResponse,
  ProtectionOptions,
  QaCheck,
  QaResponse,
  RequestSource,
  TerminologyResponse,
  TextFormat,
  ValidationIssue,
} from '@xy/shared';
import type { z } from 'zod';
import { defaultLlm, findEngine, resolveCandidates, type EngineContext, type EngineInfo } from './engines';
import { parseModelJson } from './json';
import { usesWordSpaces, type NormalizedLanguage } from './languages';
import {
  POST_EDIT_FORMAT,
  PROOFREAD_FORMAT,
  REVIEW_FORMAT,
  TERMINOLOGY_FORMAT,
  postEditMessages,
  postEditOutput,
  proofreadMessages,
  proofreadOutput,
  reviewMessages,
  reviewOutput,
  terminologyMessages,
  terminologyOutput,
  type BilingualPromptSegment,
  type PromptStyle,
} from './prompts';
import { compareMarkup, protect, type GlossaryTermSpec, type ProtectConfig } from './protect';
import { runQaChecks } from './qa';
import type { TranslationRuntime } from './runtime';
import { countCharacters, countWords } from './segments';

/**
 * LLM tasks on existing translations: post-editing, proofreading, QA (deterministic checks plus
 * an optional LLM review) and terminology extraction. Texts carry their real markup here, so
 * outputs are validated by comparing their markup with the source; a segment whose output
 * breaks markup is retried once with feedback and otherwise returned as failed.
 */

export interface UsageMeta {
  source: RequestSource;
  userId: string | null;
  apiKeyId: string | null;
  idempotencyKey: string;
}

export interface AiTaskInput {
  organizationId: string;
  source: NormalizedLanguage;
  target: NormalizedLanguage;
  model?: string | null;
  glossary: GlossaryTermSpec[];
  format: TextFormat;
  protect: ProtectionOptions;
  style: PromptStyle;
  priority: number;
  signal?: AbortSignal;
  usage: UsageMeta | null;
}

export interface BilingualSegment {
  id: string;
  source: string;
  translation: string;
}

interface Totals {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  queueMs: number;
  durationMs: number;
  target: InferenceTarget | null;
}

const newTotals = (): Totals => ({ inputTokens: 0, outputTokens: 0, costUsd: 0, queueMs: 0, durationMs: 0, target: null });

const toInferenceError = (err: unknown): InferenceError => {
  if (err instanceof GenerationFailure) return err.error;
  if (err instanceof InferenceError) return err;
  return new InferenceError('INTERNAL_ERROR', (err as Error)?.message ?? 'Task failed');
};

/** The LLM for a language pair: explicit model, LLM routes, or the default LLM. */
export function llmForPair(ctx: EngineContext, source: NormalizedLanguage, target: NormalizedLanguage, model?: string | null): EngineInfo {
  const candidates = resolveCandidates(ctx, { source, target, engine: 'llm', model });
  const first = candidates[0];
  if (!first) {
    throw new InferenceError('UNSUPPORTED_LANGUAGE_PAIR', `No available LLM handles ${source.name} (${source.code}) → ${target.name} (${target.code})`);
  }
  return first.engine;
}

/** The LLM for a task without a language pair. */
export function llmFor(ctx: EngineContext, model?: string | null): EngineInfo {
  if (model) {
    const e = findEngine(ctx, model, 'LLM');
    if (!e) {
      if (findEngine(ctx, model, 'MT')) throw new InferenceError('BAD_REQUEST', `"${model}" is an MT model; this task needs an LLM`);
      throw new InferenceError('MODEL_NOT_FOUND', `Model "${model}" was not found`);
    }
    if (!e.available) throw new InferenceError('MODEL_UNAVAILABLE', `${e.name}: ${e.reason ?? 'unavailable'}`);
    return e;
  }
  const e = defaultLlm(ctx);
  if (!e) throw new InferenceError('MODEL_UNAVAILABLE', 'No LLM is available to this organization');
  return e;
}

async function callJson<T extends z.ZodType>(
  rt: TranslationRuntime,
  targets: InferenceTarget[],
  totals: Totals,
  req: { messages: ChatMessage[]; format: ResponseFormat; schema: T; maxOutputTokens: number; priority: number; signal?: AbortSignal },
): Promise<z.infer<T> | 'invalid'> {
  let res;
  try {
    res = await rt.gateway.generate({
      targets,
      messages: req.messages,
      params: { temperature: 0.2, maxOutputTokens: req.maxOutputTokens, responseFormat: req.format, reasoning: false },
      priority: req.priority,
      signal: req.signal,
    });
  } catch (err) {
    if (err instanceof GenerationFailure) {
      totals.queueMs += err.queueWaitMs;
      totals.durationMs += err.durationMs;
    }
    throw toInferenceError(err);
  }
  totals.inputTokens += res.inputTokens;
  totals.outputTokens += res.outputTokens;
  totals.costUsd += res.estimatedCostUsd;
  totals.queueMs += res.queueWaitMs;
  totals.durationMs += res.durationMs;
  totals.target = res.target;
  if (res.cancelled) throw new InferenceError('CANCELLED', 'Request cancelled');
  try {
    return parseModelJson(res.content, req.schema);
  } catch {
    return 'invalid';
  }
}

function batches<T>(items: readonly T[], size: number, maxChars: number, len: (t: T) => number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let chars = 0;
  for (const item of items) {
    const n = len(item);
    if (cur.length && (cur.length >= size || chars + n > maxChars)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(item);
    chars += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

function markupValidation(source: string, output: string, config: ProtectConfig): { valid: boolean; issues: ValidationIssue[]; spans: number } {
  const issues = compareMarkup(source, output, config);
  return { valid: !issues.some((i) => i.severity === 'error'), issues, spans: protect(source, config).spans.length };
}

async function record(rt: TranslationRuntime, input: { organizationId: string; usage: UsageMeta | null }, engine: EngineInfo, totals: Totals, stats: { segments: number; characters: number; words: number; ok: boolean; error?: { code: string; message: string } }) {
  if (!input.usage) return;
  await recordUsage(rt.db, {
    organizationId: input.organizationId,
    idempotencyKey: input.usage.idempotencyKey,
    kind: 'AI_TRANSLATION',
    source: input.usage.source,
    status: stats.ok ? 'SUCCEEDED' : stats.error?.code === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
    userId: input.usage.userId,
    apiKeyId: input.usage.apiKeyId,
    target: totals.target,
    modelNameFallback: engine.id,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    estimatedCostUsd: totals.costUsd,
    segments: stats.segments,
    characters: stats.characters,
    words: stats.words,
    queueWaitMs: totals.queueMs,
    durationMs: totals.durationMs,
    errorCode: stats.error?.code ?? null,
    errorMessage: stats.error?.message ?? null,
  }).catch(() => undefined);
}

/**
 * Shared driver for bilingual tasks: batches → JSON → per-segment acceptance; segments that are
 * missing or rejected are retried alone with the validator's feedback, once.
 */
async function runBilingual<T extends z.ZodType<{ results: Array<{ id: string }> }>, R>(
  rt: TranslationRuntime,
  ctx: EngineContext,
  input: AiTaskInput,
  segments: readonly BilingualSegment[],
  spec: {
    messages: (segs: BilingualPromptSegment[]) => ChatMessage[];
    format: ResponseFormat;
    schema: T;
    /** Returns the result, or a rejection message for a retry. */
    accept: (seg: BilingualSegment, entry: z.infer<T>['results'][number], final: boolean) => R | string;
    failed: (seg: BilingualSegment, error: { code: string; message: string }) => R;
  },
): Promise<{ engine: EngineInfo; results: R[]; totals: Totals }> {
  const engine = llmForPair(ctx, input.source, input.target, input.model);
  const targets = await rt.router.resolve(input.organizationId, { modelId: engine.llm!.id }, 'chat');
  const totals = newTotals();
  const results = new Map<number, R>();
  const retry = new Map<number, string>();
  const local = (i: number) => `s${i + 1}`;
  const promptSeg = (i: number): BilingualPromptSegment => ({ id: local(i), source: segments[i]!.source, translation: segments[i]!.translation });
  const budget = (idx: number[]) => Math.ceil(idx.reduce((n, i) => n + segments[i]!.translation.length, 0) * 2.5) + 200 * idx.length + 200;

  const run = async (idx: number[], feedback?: string) => {
    const messages = spec.messages(idx.map(promptSeg));
    if (feedback) messages.push({ role: 'user', content: feedback });
    const out = await callJson(rt, targets, totals, { messages, format: spec.format, schema: spec.schema, maxOutputTokens: budget(idx), priority: input.priority, signal: input.signal });
    const byIdx = new Map<number, z.infer<T>['results'][number]>();
    if (out !== 'invalid') {
      for (const r of out.results) {
        const i = idx.find((k) => local(k) === String(r.id).trim());
        if (i !== undefined && !byIdx.has(i)) byIdx.set(i, r);
      }
    }
    return byIdx;
  };

  let fatal: InferenceError | null = null;
  const all = segments.map((_, i) => i);
  for (const batch of batches(all, rt.limits.llmBatchSize, rt.limits.llmBatchChars, (i) => segments[i]!.source.length + segments[i]!.translation.length)) {
    try {
      const got = await run(batch);
      for (const i of batch) {
        const entry = got.get(i);
        if (!entry) {
          retry.set(i, 'Your previous answer had no result for this segment.');
          continue;
        }
        const r = spec.accept(segments[i]!, entry, false);
        if (typeof r === 'string') retry.set(i, r);
        else results.set(i, r);
      }
    } catch (err) {
      fatal = toInferenceError(err);
      if (fatal.code === 'CANCELLED') throw fatal;
      for (const i of batch) results.set(i, spec.failed(segments[i]!, { code: fatal.code, message: fatal.message }));
    }
  }
  for (const [i, problem] of retry) {
    try {
      const got = await run([i], `Your previous answer for this segment was rejected: ${problem}. Answer again and keep all markup exactly as in the source.`);
      const entry = got.get(i);
      const r = entry ? spec.accept(segments[i]!, entry, true) : spec.failed(segments[i]!, { code: 'LLM_OUTPUT_INVALID', message: 'The model returned no usable result' });
      results.set(i, typeof r === 'string' ? spec.failed(segments[i]!, { code: 'TAG_VALIDATION_FAILED', message: r }) : r);
    } catch (err) {
      const ie = toInferenceError(err);
      if (ie.code === 'CANCELLED') throw ie;
      results.set(i, spec.failed(segments[i]!, { code: ie.code, message: ie.message }));
    }
  }
  return { engine, results: all.map((i) => results.get(i)!), totals };
}

const sourceStats = (segments: readonly BilingualSegment[]) => ({
  characters: segments.reduce((n, s) => n + countCharacters(s.source), 0),
  words: segments.reduce((n, s) => n + countWords(s.source), 0),
});

// ---------------------------------------------------------------- post-edit

export async function postEdit(rt: TranslationRuntime, ctx: EngineContext, input: AiTaskInput, segments: readonly BilingualSegment[]): Promise<PostEditResponse> {
  const config: ProtectConfig = { format: input.format, options: input.protect, glossary: [] };
  type Row = PostEditResponse['results'][number];
  const { engine, results, totals } = await runBilingual<typeof postEditOutput, Row>(rt, ctx, input, segments, {
    messages: (segs) => postEditMessages({ sourceLang: input.source.code, targetLang: input.target.code, segments: segs, glossary: input.glossary, style: input.style }),
    format: POST_EDIT_FORMAT,
    schema: postEditOutput,
    accept: (seg, entry, final) => {
      const v = markupValidation(seg.source, entry.translation, config);
      if (!v.valid) {
        const message = v.issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; ');
        if (!final) return message;
        return {
          id: seg.id,
          status: 'failed',
          translation: null,
          changed: false,
          edits: [],
          validation: { valid: false, strategy: 'passthrough', protected_spans: v.spans, issues: v.issues },
          error: { code: 'TAG_VALIDATION_FAILED', message },
        };
      }
      const changed = entry.translation !== seg.translation;
      return {
        id: seg.id,
        status: 'ok',
        translation: entry.translation,
        changed,
        edits: changed ? entry.edits : [],
        validation: { valid: true, strategy: 'passthrough', protected_spans: v.spans, issues: v.issues },
        error: null,
      };
    },
    failed: (seg, error) => ({
      id: seg.id,
      status: 'failed',
      translation: null,
      changed: false,
      edits: [],
      validation: { valid: false, strategy: 'passthrough', protected_spans: 0, issues: [] },
      error,
    }),
  });
  const ok = results.filter((r) => r.status === 'ok').length;
  await record(rt, input, engine, totals, { segments: segments.length, ...sourceStats(segments), ok: ok > 0, error: results.find((r) => r.error)?.error ?? undefined });
  return { object: 'post_edit', model: engine.id, results, usage: { input_tokens: totals.inputTokens, output_tokens: totals.outputTokens, duration_ms: totals.durationMs } };
}

// ---------------------------------------------------------------- proofread

export async function proofread(rt: TranslationRuntime, ctx: EngineContext, input: AiTaskInput, segments: readonly BilingualSegment[]): Promise<ProofreadResponse> {
  const config: ProtectConfig = { format: input.format, options: input.protect, glossary: [] };
  type Row = ProofreadResponse['results'][number];
  const { engine, results, totals } = await runBilingual<typeof proofreadOutput, Row>(rt, ctx, input, segments, {
    messages: (segs) => proofreadMessages({ sourceLang: input.source.code, targetLang: input.target.code, segments: segs, glossary: input.glossary, style: input.style }),
    format: PROOFREAD_FORMAT,
    schema: proofreadOutput,
    accept: (seg, entry, final) => {
      const issues = entry.issues.map((i) => ({ type: i.type, severity: i.severity, description: i.description, suggestion: i.suggestion ?? null }));
      const v = markupValidation(seg.source, entry.corrected, config);
      if (!v.valid) {
        const message = v.issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; ');
        if (!final) return message;
        return {
          id: seg.id,
          status: 'failed',
          corrected: null,
          issues,
          validation: { valid: false, strategy: 'passthrough', protected_spans: v.spans, issues: v.issues },
          error: { code: 'TAG_VALIDATION_FAILED', message: `The corrected text broke markup: ${message}` },
        };
      }
      return {
        id: seg.id,
        status: 'ok',
        corrected: entry.corrected,
        issues,
        validation: { valid: true, strategy: 'passthrough', protected_spans: v.spans, issues: v.issues },
        error: null,
      };
    },
    failed: (seg, error) => ({
      id: seg.id,
      status: 'failed',
      corrected: null,
      issues: [],
      validation: { valid: false, strategy: 'passthrough', protected_spans: 0, issues: [] },
      error,
    }),
  });
  const ok = results.filter((r) => r.status === 'ok').length;
  await record(rt, input, engine, totals, { segments: segments.length, ...sourceStats(segments), ok: ok > 0, error: results.find((r) => r.error)?.error ?? undefined });
  return { object: 'proofread', model: engine.id, results, usage: { input_tokens: totals.inputTokens, output_tokens: totals.outputTokens, duration_ms: totals.durationMs } };
}

// ---------------------------------------------------------------- QA

export interface QaTaskInput extends AiTaskInput {
  checks?: readonly QaCheck[];
  maxLengthRatio: number;
  maxLength?: number;
  llmReview: boolean;
}

export async function qualityCheck(rt: TranslationRuntime, ctx: EngineContext, input: QaTaskInput, segments: readonly BilingualSegment[]): Promise<QaResponse> {
  const config: ProtectConfig = { format: input.format, options: input.protect, glossary: input.glossary };
  const results: QaResponse['results'] = segments.map((seg) => {
    const issues = runQaChecks({
      source: seg.source,
      target: seg.translation,
      sourceLang: input.source.code,
      targetLang: input.target.code,
      glossary: input.glossary,
      protect: config,
      checks: input.checks,
      maxLengthRatio: input.maxLengthRatio,
      maxLength: input.maxLength,
    });
    return { id: seg.id, passed: !issues.some((i) => i.severity === 'error'), issues, llm_review: null, llm_error: null };
  });

  const totals = newTotals();
  let model: string | null = null;
  if (input.llmReview) {
    let engine: EngineInfo | null = null;
    try {
      engine = llmForPair(ctx, input.source, input.target, input.model);
      model = engine.id;
      const targets = await rt.router.resolve(input.organizationId, { modelId: engine.llm!.id }, 'chat');
      const all = segments.map((_, i) => i);
      for (const batch of batches(all, rt.limits.llmBatchSize, rt.limits.llmBatchChars, (i) => segments[i]!.source.length + segments[i]!.translation.length)) {
        try {
          const out = await callJson(rt, targets, totals, {
            messages: reviewMessages({
              sourceLang: input.source.code,
              targetLang: input.target.code,
              segments: batch.map((i) => ({ id: `s${i + 1}`, source: segments[i]!.source, translation: segments[i]!.translation })),
            }),
            format: REVIEW_FORMAT,
            schema: reviewOutput,
            maxOutputTokens: 300 * batch.length + 300,
            priority: input.priority,
            signal: input.signal,
          });
          for (const i of batch) {
            const r = out === 'invalid' ? undefined : out.results.find((x) => String(x.id).trim() === `s${i + 1}`);
            if (r) results[i]!.llm_review = { score: Math.round(r.score), errors: r.errors };
            else results[i]!.llm_error = { code: 'LLM_OUTPUT_INVALID', message: 'The model returned no review for this segment' };
          }
        } catch (err) {
          const ie = toInferenceError(err);
          if (ie.code === 'CANCELLED') throw ie;
          for (const i of batch) results[i]!.llm_error = { code: ie.code, message: ie.message };
        }
      }
    } catch (err) {
      const ie = toInferenceError(err);
      if (ie.code === 'CANCELLED') throw ie;
      for (const r of results) r.llm_error = { code: ie.code, message: ie.message };
    }
    if (engine) {
      const reviewed = results.filter((r) => r.llm_review).length;
      await record(rt, input, engine, totals, {
        segments: segments.length,
        ...sourceStats(segments),
        ok: reviewed > 0,
        error: results.find((r) => r.llm_error)?.llm_error ?? undefined,
      });
    }
  }

  const issues = results.flatMap((r) => r.issues);
  return {
    object: 'qa',
    model,
    results,
    summary: {
      segments: results.length,
      passed: results.filter((r) => r.passed).length,
      errors: issues.filter((i) => i.severity === 'error').length,
      warnings: issues.filter((i) => i.severity === 'warning').length,
    },
    usage: { input_tokens: totals.inputTokens, output_tokens: totals.outputTokens, duration_ms: totals.durationMs },
  };
}

// ---------------------------------------------------------------- terminology

function occurrences(texts: readonly string[], term: string): number {
  const body = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!body) return 0;
  const re = new RegExp(usesWordSpaces(term) ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, 'giu');
  return texts.reduce((n, t) => n + (t.match(re)?.length ?? 0), 0);
}

export async function extractTerminology(
  rt: TranslationRuntime,
  ctx: EngineContext,
  input: {
    organizationId: string;
    source: NormalizedLanguage;
    target: NormalizedLanguage | null;
    texts: readonly string[];
    maxTerms: number;
    domain?: string;
    model?: string | null;
    priority: number;
    signal?: AbortSignal;
    usage: UsageMeta | null;
  },
): Promise<TerminologyResponse> {
  const engine = input.target ? llmForPair(ctx, input.source, input.target, input.model) : llmFor(ctx, input.model);
  const targets = await rt.router.resolve(input.organizationId, { modelId: engine.llm!.id }, 'chat');
  const totals = newTotals();
  const merged = new Map<string, { term: string; translation: string | null; definition: string | null }>();
  let error: InferenceError | null = null;

  const chunks = batches(
    input.texts.map((t) => t.slice(0, 8000)),
    1000,
    8000,
    (t) => t.length,
  );
  for (const chunk of chunks) {
    try {
      const out = await callJson(rt, targets, totals, {
        messages: terminologyMessages({ sourceLang: input.source.code, targetLang: input.target?.code, texts: chunk, maxTerms: input.maxTerms, domain: input.domain }),
        format: TERMINOLOGY_FORMAT,
        schema: terminologyOutput,
        maxOutputTokens: Math.min(8000, 60 * input.maxTerms + 200),
        priority: input.priority,
        signal: input.signal,
      });
      if (out === 'invalid') {
        error = new InferenceError('PROVIDER_ERROR', 'The model did not return a valid term list');
        continue;
      }
      for (const t of out.terms) {
        const key = t.term.trim().toLowerCase();
        if (!key || merged.has(key)) continue;
        merged.set(key, { term: t.term.trim(), translation: input.target ? (t.translation?.trim() || null) : null, definition: t.definition?.trim() || null });
      }
    } catch (err) {
      error = toInferenceError(err);
      if (error.code === 'CANCELLED') throw error;
    }
  }

  // Keep only terms that really occur in the texts (drops invented terms).
  const terms = [...merged.values()]
    .map((t) => ({ ...t, frequency: occurrences(input.texts, t.term) }))
    .filter((t) => t.frequency > 0)
    .slice(0, input.maxTerms);

  await record(rt, input, engine, totals, {
    segments: input.texts.length,
    characters: input.texts.reduce((n, t) => n + countCharacters(t), 0),
    words: input.texts.reduce((n, t) => n + countWords(t), 0),
    ok: merged.size > 0 || !error,
    error: error ? { code: error.code, message: error.message } : undefined,
  });
  if (merged.size === 0 && error) throw error;
  return { object: 'terminology', model: engine.id, terms, usage: { input_tokens: totals.inputTokens, output_tokens: totals.outputTokens, duration_ms: totals.durationMs } };
}
