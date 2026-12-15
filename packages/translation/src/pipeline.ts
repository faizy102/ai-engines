import { GenerationFailure, InferenceError, type InferenceTarget } from '@xy/ai-core';
import { recordUsage } from '@xy/platform';
import type {
  EngineChoice,
  ProtectionOptions,
  RequestSource,
  SegmentResult,
  TextFormat,
  TranslationUsage,
  ValidationIssue,
} from '@xy/shared';
import { mtEngineFor, resolveCandidates, type Candidate, type EngineContext, type MtOutput } from './engines';
import { parseModelJson } from './json';
import { tryNormalizeLanguage, type NormalizedLanguage } from './languages';
import { translateFormat, translateMessages, translateOutput, type PromptStyle, type TmSuggestion } from './prompts';
import { joinLines, plainText, protect, splitRuns, type GlossaryTermSpec, type ProtectConfig } from './protect';
import { AUTO_CHECKS, runQaChecks } from './qa';
import { cacheGet, cacheKey, cachePut, findTmMatches, markTmUsed, saveToTm } from './resources';
import type { TranslationRuntime } from './runtime';
import { finishLine, passthroughLine, prepareSegment, validationOf, type PreparedSegment } from './segments';

/**
 * The translation pipeline shared by the synchronous endpoints and batch jobs:
 *
 *   detect source (optional) → resolve engines for the pair → per engine:
 *     MT : protect by line → cache → MT service in chunks (scheduler slots) → restore and
 *          validate sentinels → split fallback for lines that fail → QA checks
 *     LLM: protect → batches with context, glossary, TM → JSON → restore and validate →
 *          retry failures one by one with feedback → QA checks
 *   → engine failures fall through to the next candidate engine → usage ledger.
 *
 * Every result carries its segment id. A segment whose output fails validation is returned
 * as failed with its issues, never with damaged markup.
 */

export interface SegmentIn {
  id: string;
  text: string;
  previous?: string;
  next?: string;
}

export interface TranslateTask {
  organizationId: string;
  segments: SegmentIn[];
  /** null: detect per segment. */
  source: NormalizedLanguage | null;
  target: NormalizedLanguage;
  engine: EngineChoice;
  model?: string | null;
  format: TextFormat;
  protect: ProtectionOptions;
  glossary: GlossaryTermSpec[];
  glossaryMode: 'enforce' | 'check';
  style: PromptStyle;
  documentContext?: string;
  tm?: { enabled: boolean; minScore: number; maxMatches: number };
  beamSize?: number;
  alternatives: number;
  useCache: boolean;
  saveToTm: boolean;
  priority: number;
  signal?: AbortSignal;
  /** null: the caller records usage itself. */
  usage: { source: RequestSource; userId: string | null; apiKeyId: string | null; idempotencyPrefix: string } | null;
  /** Known detections (batch jobs store them), by segment index. */
  detected?: ReadonlyArray<{ code: string; confidence: number } | null>;
}

export interface TranslateOutcome {
  results: SegmentResult[];
  usage: TranslationUsage;
  queueMs: number;
  primary: { engine: 'mt' | 'llm'; model: string; version: string | null } | null;
  /** Segments that failed because no engine could run (worth retrying later). */
  engineFailures: number;
  detections: Array<{ code: string; confidence: number } | null>;
}

interface RunStats {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  queueMs: number;
  durationMs: number;
  cachedSegments: number;
  target: InferenceTarget | null;
}

interface RunResult {
  results: Map<number, SegmentResult>;
  engineErrors: Map<number, InferenceError>;
  stats: RunStats;
}

interface Item {
  index: number;
  seg: SegmentIn;
}

const toInferenceError = (err: unknown): InferenceError => {
  if (err instanceof GenerationFailure) return err.error;
  if (err instanceof InferenceError) return err;
  return new InferenceError('INTERNAL_ERROR', (err as Error)?.message ?? 'Translation failed');
};

function emptyValidation(issues: ValidationIssue[] = []): SegmentResult['validation'] {
  return { valid: issues.every((i) => i.severity !== 'error'), strategy: 'none', protected_spans: 0, issues };
}

export function failedResult(
  seg: SegmentIn,
  target: string,
  error: { code: string; message: string },
  extra: Partial<SegmentResult> = {},
): SegmentResult {
  const p = prepareSegment(seg.id, seg.text, { format: 'text', options: { tags: false, placeholders: false, urls: false, emails: false, escapes: false, numbers: false, terms: [] } }, false);
  return {
    id: seg.id,
    status: 'failed',
    translation: null,
    source_lang: null,
    detected_source_lang: null,
    target_lang: target,
    engine: null,
    model: null,
    model_version: null,
    cached: false,
    alternatives: [],
    validation: emptyValidation(),
    error,
    characters: p.characters,
    words: p.words,
    ...extra,
  };
}

// ---------------------------------------------------------------- detection

/**
 * Per-segment language detection through the MT service. Short or low-confidence segments
 * take the language detected for the whole batch, which is far more reliable.
 */
export async function detectLanguages(
  rt: TranslationRuntime,
  texts: readonly string[],
  signal?: AbortSignal,
): Promise<Array<{ code: string; confidence: number } | null>> {
  if (!rt.mt) {
    throw new InferenceError('TRANSLATION_SERVICE_UNAVAILABLE', 'Language detection needs the translation service; send source_lang instead');
  }
  const raw: Array<{ language: string | null; confidence: number }> = [];
  for (let i = 0; i < texts.length; i += 100) raw.push(...(await rt.mt.detect(texts.slice(i, i + 100), signal)));
  const weak = (i: number) => !raw[i]?.language || (raw[i]?.confidence ?? 0) < 0.5 || (texts[i] ?? '').trim().length < 12;
  let batch: { language: string | null; confidence: number } | null = null;
  if (texts.some((_, i) => weak(i))) {
    const joined = texts.join('\n').slice(0, 5000);
    if (joined.trim()) [batch] = (await rt.mt.detect([joined], signal)) as [{ language: string | null; confidence: number }];
  }
  return texts.map((text, i) => {
    if (!text.trim() || !/\p{L}/u.test(text)) return batch?.language ? { code: batch.language, confidence: 0 } : null;
    const r = raw[i]!;
    if (!weak(i) && r.language) return { code: r.language, confidence: Math.round(r.confidence * 1000) / 1000 };
    if (batch?.language) return { code: batch.language, confidence: Math.round(Math.min(batch.confidence, r.confidence || batch.confidence) * 1000) / 1000 };
    return r.language ? { code: r.language, confidence: r.confidence } : null;
  });
}

// ---------------------------------------------------------------- main entry

export async function translateSegments(rt: TranslationRuntime, ctx: EngineContext, task: TranslateTask): Promise<TranslateOutcome> {
  const results: Array<SegmentResult | undefined> = new Array(task.segments.length);
  const usage: TranslationUsage = { segments: 0, characters: 0, words: 0, input_tokens: 0, output_tokens: 0, cached_segments: 0 };
  let queueMs = 0;
  let engineFailures = 0;
  let primary: TranslateOutcome['primary'] = null;

  // Group segments by source language.
  let detections: Array<{ code: string; confidence: number } | null> = task.segments.map(() => null);
  const groups = new Map<string, { source: NormalizedLanguage; items: Item[] }>();
  if (task.source) {
    groups.set(task.source.code, { source: task.source, items: task.segments.map((seg, index) => ({ index, seg })) });
  } else {
    const known = task.detected;
    const missing = task.segments.map((_, i) => i).filter((i) => !known?.[i]);
    detections = task.segments.map((_, i) => known?.[i] ?? null);
    if (missing.length > 0) {
      const found = await detectLanguages(rt, missing.map((i) => task.segments[i]!.text), task.signal);
      missing.forEach((segIndex, k) => (detections[segIndex] = found[k] ?? null));
    }
    task.segments.forEach((seg, index) => {
      const lang = tryNormalizeLanguage(detections[index]?.code);
      if (!lang) {
        results[index] = failedResult(seg, task.target.code, { code: 'LANGUAGE_DETECTION_FAILED', message: 'Could not detect the source language; send source_lang' });
        return;
      }
      const g = groups.get(lang.code) ?? { source: lang, items: [] };
      g.items.push({ index, seg });
      groups.set(lang.code, g);
    });
  }

  let groupNo = 0;
  for (const group of groups.values()) {
    groupNo++;
    const detectedOf = (i: number) => (task.source ? null : detections[i] ?? null);
    let candidates: Candidate[];
    try {
      candidates = resolveCandidates(ctx, { source: group.source, target: task.target, engine: task.engine, model: task.model });
    } catch (err) {
      if (task.source) throw err;
      const ie = toInferenceError(err);
      for (const it of group.items) {
        results[it.index] = failedResult(it.seg, task.target.code, { code: ie.code, message: ie.message }, { source_lang: group.source.code, detected_source_lang: detectedOf(it.index) });
      }
      continue;
    }
    if (candidates.length === 0) {
      const message = `No available engine translates ${group.source.name} (${group.source.code}) to ${task.target.name} (${task.target.code})`;
      if (task.source) throw new InferenceError('UNSUPPORTED_LANGUAGE_PAIR', message);
      for (const it of group.items) {
        results[it.index] = failedResult(it.seg, task.target.code, { code: 'UNSUPPORTED_LANGUAGE_PAIR', message }, { source_lang: group.source.code, detected_source_lang: detectedOf(it.index) });
      }
      continue;
    }

    let pending = group.items;
    let lastError: InferenceError | null = null;
    let candNo = 0;
    for (const cand of candidates) {
      if (pending.length === 0) break;
      candNo++;
      if (task.signal?.aborted) throw new InferenceError('CANCELLED', 'Request cancelled');
      const run = cand.engine.type === 'MT' ? await runMt(rt, ctx, task, cand, pending) : await runLlm(rt, ctx, task, cand, group.source, pending);
      queueMs += run.stats.queueMs;
      usage.input_tokens += run.stats.inputTokens;
      usage.output_tokens += run.stats.outputTokens;
      usage.cached_segments += run.stats.cachedSegments;
      const finished = [...run.results.entries()];
      for (const [index, r] of finished) {
        results[index] = { ...r, source_lang: group.source.code, detected_source_lang: detectedOf(index) };
        usage.segments++;
        usage.characters += r.characters;
        usage.words += r.words;
      }
      if (finished.length > 0 && !primary) {
        primary = { engine: cand.engine.type === 'MT' ? 'mt' : 'llm', model: cand.engine.id, version: cand.engine.version };
      }
      await recordRunUsage(rt, ctx, task, cand, run, `${groupNo}:${candNo}`);
      if (run.engineErrors.size > 0) lastError = [...run.engineErrors.values()][0]!;
      if (lastError?.code === 'CANCELLED') throw lastError;
      pending = pending.filter((it) => run.engineErrors.has(it.index));
    }
    if (pending.length > 0) {
      const err = lastError ?? new InferenceError('MODEL_UNAVAILABLE', 'No engine could translate these segments');
      engineFailures += pending.length;
      for (const it of pending) {
        results[it.index] = failedResult(it.seg, task.target.code, { code: err.code, message: err.message }, { source_lang: group.source.code, detected_source_lang: detectedOf(it.index) });
      }
      if (task.usage) {
        const chars = pending.reduce((n, it) => n + [...it.seg.text].length, 0);
        await recordUsage(rt.db, {
          organizationId: task.organizationId,
          idempotencyKey: `${task.usage.idempotencyPrefix}:${groupNo}:unrouted`,
          kind: candidates[0]!.engine.type === 'MT' ? 'TRANSLATION' : 'AI_TRANSLATION',
          source: task.usage.source,
          status: err.code === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
          userId: task.usage.userId,
          apiKeyId: task.usage.apiKeyId,
          modelNameFallback: candidates[0]!.engine.id,
          segments: pending.length,
          characters: chars,
          errorCode: err.code,
          errorMessage: err.message,
        }).catch(() => undefined);
      }
    }
  }

  if (task.saveToTm) {
    const entries = results
      .filter((r): r is SegmentResult => !!r && r.status === 'ok' && !!r.translation && !!r.source_lang)
      .map((r) => ({ sourceLang: r.source_lang!, targetLang: task.target.code, sourceText: task.segments.find((s) => s.id === r.id)!.text, targetText: r.translation! }));
    await saveToTm(rt.db, task.organizationId, entries, 'JOB', task.style.domain).catch(() => undefined);
  }

  return {
    results: results.map((r, i) => r ?? failedResult(task.segments[i]!, task.target.code, { code: 'INTERNAL_ERROR', message: 'Segment was not processed' })),
    usage,
    queueMs,
    primary,
    engineFailures,
    detections,
  };
}

async function recordRunUsage(rt: TranslationRuntime, ctx: EngineContext, task: TranslateTask, cand: Candidate, run: RunResult, suffix: string) {
  if (!task.usage) return;
  const all = [...run.results.values()];
  const ok = all.filter((r) => r.status === 'ok');
  const failed = all.filter((r) => r.status === 'failed');
  const sum = (rs: SegmentResult[], k: 'characters' | 'words') => rs.reduce((n, r) => n + r[k], 0);
  const base = {
    organizationId: ctx.organizationId,
    kind: cand.engine.type === 'MT' ? ('TRANSLATION' as const) : ('AI_TRANSLATION' as const),
    source: task.usage.source,
    userId: task.usage.userId,
    apiKeyId: task.usage.apiKeyId,
    target: run.stats.target,
    modelNameFallback: cand.engine.id,
    providerNameFallback: cand.engine.type === 'MT' ? 'XY Translate' : undefined,
  };
  if (ok.length > 0) {
    await recordUsage(rt.db, {
      ...base,
      idempotencyKey: `${task.usage.idempotencyPrefix}:${suffix}:ok`,
      status: 'SUCCEEDED',
      segments: ok.length,
      characters: sum(ok, 'characters'),
      words: sum(ok, 'words'),
      cachedSegments: run.stats.cachedSegments,
      inputTokens: run.stats.inputTokens,
      outputTokens: run.stats.outputTokens,
      durationMs: run.stats.durationMs,
      queueWaitMs: run.stats.queueMs,
      estimatedCostUsd: run.stats.costUsd,
    }).catch(() => undefined);
  }
  if (failed.length > 0) {
    await recordUsage(rt.db, {
      ...base,
      idempotencyKey: `${task.usage.idempotencyPrefix}:${suffix}:invalid`,
      status: 'FAILED',
      segments: failed.length,
      characters: sum(failed, 'characters'),
      words: sum(failed, 'words'),
      inputTokens: ok.length ? 0 : run.stats.inputTokens,
      outputTokens: ok.length ? 0 : run.stats.outputTokens,
      estimatedCostUsd: ok.length ? 0 : run.stats.costUsd,
      errorCode: failed[0]!.error?.code ?? 'VALIDATION_FAILED',
      errorMessage: failed[0]!.error?.message ?? null,
    }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------- shared result building

function qaIssues(task: TranslateTask, source: string, target: string, sourceLang: string, targetLang: string, glossary: readonly GlossaryTermSpec[], config: ProtectConfig): ValidationIssue[] {
  return runQaChecks({ source, target, sourceLang, targetLang, glossary, protect: config, checks: AUTO_CHECKS }).map((q) => ({
    code: q.code,
    severity: q.severity,
    message: q.message,
  }));
}

function resultFrom(
  p: PreparedSegment,
  cand: Candidate,
  translation: string,
  strategy: 'placeholders' | 'split',
  issues: ValidationIssue[],
  extra: { cached: boolean; alternatives: string[] },
  targetCode: string,
): SegmentResult {
  const validation = validationOf(p, strategy, issues);
  const firstError = issues.find((i) => i.severity === 'error');
  return {
    id: p.id,
    status: validation.valid ? 'ok' : 'failed',
    translation: validation.valid ? translation : null,
    source_lang: null,
    detected_source_lang: null,
    target_lang: targetCode,
    engine: cand.engine.type === 'MT' ? 'mt' : 'llm',
    model: cand.engine.id,
    model_version: cand.engine.version,
    cached: extra.cached,
    alternatives: validation.valid ? extra.alternatives : [],
    validation,
    error: firstError ? { code: errorCodeOf(firstError.code), message: firstError.message } : null,
    characters: p.characters,
    words: p.words,
  };
}

function errorCodeOf(issueCode: string): string {
  if (issueCode.startsWith('TAG')) return 'TAG_VALIDATION_FAILED';
  return issueCode === 'SEGMENT_TOO_LONG' ? issueCode : 'VALIDATION_FAILED';
}

// ---------------------------------------------------------------- MT

const TOO_LONG: ValidationIssue = {
  code: 'SEGMENT_TOO_LONG',
  severity: 'error',
  message: 'A sentence in this segment is longer than the MT model accepts, so its translation would be cut off. Split the sentence, or use an LLM engine.',
};

/** Sentence-final punctuation of Chinese and Japanese, which is not followed by a space. */
const FULLWIDTH_END = /[\u3002\uff01\uff1f\u300d\u300f\uff09]$/;
const HORIZONTAL_SPACE = /^[ \t\u00a0]+$/;

/** Joins translated lines and sentences; drops the space between sentences after "。" and the like. */
function joinPieces(texts: string[], breaks: readonly string[]): string {
  return joinLines(
    texts,
    breaks.map((b, i) => (HORIZONTAL_SPACE.test(b) && FULLWIDTH_END.test(texts[i]!.trimEnd()) ? '' : b)),
  );
}

async function runMt(rt: TranslationRuntime, ctx: EngineContext, task: TranslateTask, cand: Candidate, items: Item[]): Promise<RunResult> {
  const stats: RunStats = { inputTokens: 0, outputTokens: 0, costUsd: 0, queueMs: 0, durationMs: 0, cachedSegments: 0, target: null };
  const out: RunResult = { results: new Map(), engineErrors: new Map(), stats };
  const engine = (() => {
    try {
      return mtEngineFor(rt, cand.engine);
    } catch (err) {
      for (const it of items) out.engineErrors.set(it.index, toInferenceError(err));
      return null;
    }
  })();
  if (!engine) return out;

  const config: ProtectConfig = {
    format: task.format,
    options: task.protect,
    glossary: task.glossaryMode === 'enforce' ? task.glossary : task.glossary.filter((g) => g.doNotTranslate),
  };
  const qaGlossary = task.glossaryMode === 'check' ? task.glossary : [];
  // CTranslate2 models translate sentence by sentence; TranslateGemma (an LLM) takes whole lines.
  const sentenceLocale = cand.engine.mt?.family === 'TRANSLATEGEMMA' ? undefined : cand.sourceCode;
  const prepared = items.map((it) => prepareSegment(it.seg.id, it.seg.text, config, true, sentenceLocale));
  const beam = task.beamSize ?? null;
  const useCache = task.useCache && ctx.settings.cacheEnabled && task.alternatives === 0;
  const keyOf = (text: string) => cacheKey({ model: engine.id, version: engine.version, source: cand.sourceCode, target: cand.targetCode, text, beam });

  /** Translates distinct texts: cache first, then the engine in chunks. */
  async function translateTexts(texts: string[], alternatives: number) {
    const outputs = new Map<string, MtOutput>();
    const errors = new Map<string, InferenceError>();
    const cached = new Set<string>();
    const unique = [...new Set(texts)];
    let todo = unique;
    if (useCache && unique.length > 0) {
      const keys = new Map(unique.map((t) => [keyOf(t), t]));
      const hits = await cacheGet(rt.db, ctx.organizationId, [...keys.keys()], ctx.settings.cacheTtlDays);
      for (const [k, translation] of hits) {
        const t = keys.get(k)!;
        outputs.set(t, { text: translation, alternatives: [] });
        cached.add(t);
      }
      todo = unique.filter((t) => !cached.has(t));
    }
    for (let i = 0; i < todo.length; i += rt.limits.chunkSize) {
      const chunk = todo.slice(i, i + rt.limits.chunkSize);
      try {
        const res = await engine!.translate(chunk, cand.sourceCode, cand.targetCode, { beamSize: task.beamSize, alternatives, priority: task.priority, signal: task.signal });
        stats.inputTokens += res.inputTokens;
        stats.outputTokens += res.outputTokens;
        stats.queueMs += res.queueMs;
        stats.durationMs += res.durationMs;
        chunk.forEach((t, k) => outputs.set(t, res.outputs[k]!));
      } catch (err) {
        const ie = toInferenceError(err);
        if (ie.code === 'CANCELLED') throw ie;
        for (const t of chunk) errors.set(t, ie);
      }
    }
    return { outputs, errors, cached };
  }

  // Phase 1: whole lines with sentinels.
  const lineInputs = prepared.flatMap((p) => p.lines.filter((l) => l.translatable).map((l) => l.input));
  const phase1 = await translateTexts(lineInputs, task.alternatives);

  // Restore; collect lines that need the split fallback.
  type LineOutcome =
    | { text: string; split: boolean; issues: string[] }
    | { error: InferenceError }
    | { pendingSplit: true; issues: string[] }
    | { tooLong: true };
  const lineOutcomes = prepared.map((p) =>
    p.lines.map((line): LineOutcome => {
      if (!line.translatable) return { text: passthroughLine(line), split: false, issues: [] };
      const err = phase1.errors.get(line.input);
      if (err) return { error: err };
      const output = phase1.outputs.get(line.input)!;
      if (output.truncated) return { tooLong: true };
      const r = finishLine(line, output.text);
      if (r.valid) return { text: r.text, split: false, issues: [] };
      return { pendingSplit: true, issues: r.issues.map((i) => i.code) };
    }),
  );
  const toCache: Array<{ key: string; model: string; version: string; source: string; target: string; translation: string }> = [];
  prepared.forEach((p, pi) =>
    p.lines.forEach((line, li) => {
      const o = lineOutcomes[pi]![li]!;
      if ('text' in o && line.translatable && !phase1.cached.has(line.input)) {
        toCache.push({ key: keyOf(line.input), model: engine.id, version: engine.version, source: cand.sourceCode, target: cand.targetCode, translation: phase1.outputs.get(line.input)!.text.trim() });
      }
    }),
  );

  // Phase 2: split fallback, text runs only (no sentinels, always structurally valid).
  const plans = new Map<string, ReturnType<typeof splitRuns>>();
  prepared.forEach((p, pi) =>
    p.lines.forEach((line, li) => {
      if ('pendingSplit' in lineOutcomes[pi]![li]!) plans.set(`${pi}:${li}`, splitRuns(line.protected));
    }),
  );
  const runTexts = [...plans.values()].flatMap((plan) => plan.runs);
  const phase2 = runTexts.length ? await translateTexts(runTexts, 0) : { outputs: new Map<string, MtOutput>(), errors: new Map<string, InferenceError>(), cached: new Set<string>() };
  for (const [key, plan] of plans) {
    const [pi, li] = key.split(':').map(Number) as [number, number];
    const prev = lineOutcomes[pi]![li]! as { pendingSplit: true; issues: string[] };
    const failed = plan.runs.map((r) => phase2.errors.get(r)).find(Boolean);
    if (failed) {
      lineOutcomes[pi]![li] = { error: failed };
      continue;
    }
    if (plan.runs.some((r) => phase2.outputs.get(r)!.truncated)) {
      lineOutcomes[pi]![li] = { tooLong: true };
      continue;
    }
    lineOutcomes[pi]![li] = { text: prepared[pi]!.lines[li]!.lead + plan.assemble(plan.runs.map((r) => phase2.outputs.get(r)!.text.trim())) + prepared[pi]!.lines[li]!.trail, split: true, issues: prev.issues };
    for (const r of plan.runs) {
      if (!phase2.cached.has(r)) toCache.push({ key: keyOf(r), model: engine.id, version: engine.version, source: cand.sourceCode, target: cand.targetCode, translation: phase2.outputs.get(r)!.text.trim() });
    }
  }

  // Assemble segments.
  prepared.forEach((p, pi) => {
    const item = items[pi]!;
    const outcomes = lineOutcomes[pi]!;
    const error = outcomes.find((o): o is { error: InferenceError } => 'error' in o);
    if (error) {
      out.engineErrors.set(item.index, error.error);
      return;
    }
    if (outcomes.some((o) => 'tooLong' in o)) {
      out.results.set(item.index, resultFrom(p, cand, '', 'placeholders', [TOO_LONG], { cached: false, alternatives: [] }, task.target.code));
      return;
    }
    const lines = outcomes as Array<{ text: string; split: boolean; issues: string[] }>;
    const translation = joinPieces(lines.map((l) => l.text), p.breaks);
    const usedSplit = lines.some((l) => l.split);
    const issues: ValidationIssue[] = [];
    if (usedSplit) {
      const codes = [...new Set(lines.flatMap((l) => l.issues))];
      issues.push({
        code: 'PLACEHOLDER_FALLBACK',
        severity: 'info',
        message: `The engine did not carry the tags through reliably (${codes.join(', ')}), so the text between tags was translated piece by piece. Check word order around tags.`,
      });
    }
    issues.push(...qaIssues(task, p.text, translation, cand.sourceCode, cand.targetCode, qaGlossary, config));
    const translatable = p.lines.filter((l) => l.translatable);
    const cached = translatable.length > 0 && translatable.every((l) => phase1.cached.has(l.input)) && !usedSplit;
    if (cached) stats.cachedSegments++;
    let alternatives: string[] = [];
    if (task.alternatives > 0 && p.lines.length === 1 && translatable.length === 1 && !usedSplit) {
      const line = p.lines[0]!;
      alternatives = (phase1.outputs.get(line.input)?.alternatives ?? [])
        .map((a) => finishLine(line, a))
        .filter((r) => r.valid && r.text !== translation)
        .map((r) => r.text);
    }
    out.results.set(item.index, resultFrom(p, cand, translation, usedSplit ? 'split' : 'placeholders', issues, { cached, alternatives }, task.target.code));
  });

  if (useCache) await cachePut(rt.db, ctx.organizationId, toCache.filter((c) => c.translation.length > 0));
  return out;
}

// ---------------------------------------------------------------- LLM

const LOCAL_ID = (i: number) => `s${i + 1}`;

async function runLlm(
  rt: TranslationRuntime,
  ctx: EngineContext,
  task: TranslateTask,
  cand: Candidate,
  source: NormalizedLanguage,
  items: Item[],
): Promise<RunResult> {
  const stats: RunStats = { inputTokens: 0, outputTokens: 0, costUsd: 0, queueMs: 0, durationMs: 0, cachedSegments: 0, target: null };
  const out: RunResult = { results: new Map(), engineErrors: new Map(), stats };
  let targets: InferenceTarget[];
  try {
    targets = await rt.router.resolve(ctx.organizationId, { modelId: cand.engine.llm!.id }, 'chat');
    stats.target = targets[0] ?? null;
  } catch (err) {
    for (const it of items) out.engineErrors.set(it.index, toInferenceError(err));
    return out;
  }

  // Only do-not-translate terms become spans; the LLM gets the glossary as instructions.
  const config: ProtectConfig = { format: task.format, options: task.protect, glossary: task.glossary.filter((g) => g.doNotTranslate) };
  const prepared = items.map((it) => prepareSegment(it.seg.id, it.seg.text, config, false));
  const style: PromptStyle = { ...task.style };
  // Neighbouring segments are context only: plain text, so no raw markup invites raw tags.
  const contextText = (text: string) => plainText(protect(text, config)).slice(0, 1000);

  // Translation memory suggestions per segment.
  const tmFor = new Map<number, TmSuggestion[]>();
  const usedTm: string[] = [];
  if (task.tm?.enabled) {
    for (let k = 0; k < prepared.length; k++) {
      const p = prepared[k]!;
      if (!p.lines[0]!.translatable) continue;
      const matches = await findTmMatches(rt.db, ctx.organizationId, source.sourceCandidates, task.target.targetCandidates, p.text, task.tm.minScore, task.tm.maxMatches).catch(() => []);
      if (matches.length) {
        tmFor.set(k, matches.map((m) => ({ source: m.sourceText, target: m.targetText, score: m.score })));
        usedTm.push(...matches.map((m) => m.id));
      }
    }
  }

  const done = new Map<number, SegmentResult>();
  const retry = new Map<number, string>();

  prepared.forEach((p, k) => {
    if (!p.lines[0]!.translatable) {
      const text = passthroughLine(p.lines[0]!);
      done.set(k, resultFrom(p, cand, text, 'placeholders', [], { cached: false, alternatives: [] }, task.target.code));
    }
  });

  async function call(indices: number[], feedback?: string): Promise<Map<number, { translation: string; alternatives: string[] }> | InferenceError | 'invalid'> {
    const segments = indices.map((k) => ({
      id: LOCAL_ID(k),
      text: prepared[k]!.lines[0]!.input,
      ...(items[k]!.seg.previous ? { previous: contextText(items[k]!.seg.previous!) } : {}),
      ...(items[k]!.seg.next ? { next: contextText(items[k]!.seg.next!) } : {}),
    }));
    const tm = [...new Map(indices.flatMap((k) => tmFor.get(k) ?? []).map((m) => [m.source, m])).values()].sort((a, b) => b.score - a.score).slice(0, 6);
    const messages = translateMessages({
      sourceLang: cand.sourceCode,
      targetLang: cand.targetCode,
      segments,
      glossary: task.glossary,
      style,
      documentContext: task.documentContext,
      tm,
      alternatives: task.alternatives,
      feedback,
    });
    const chars = segments.reduce((n, s) => n + s.text.length, 0);
    try {
      const res = await rt.gateway.generate({
        targets,
        messages,
        params: {
          temperature: 0.2,
          maxOutputTokens: Math.ceil(chars * (1 + task.alternatives) * 1.2) + 120 * segments.length + 200,
          responseFormat: translateFormat(task.alternatives),
          reasoning: false,
        },
        priority: task.priority,
        signal: task.signal,
      });
      stats.inputTokens += res.inputTokens;
      stats.outputTokens += res.outputTokens;
      stats.queueMs += res.queueWaitMs;
      stats.durationMs += res.durationMs;
      stats.costUsd += res.estimatedCostUsd;
      stats.target = res.target;
      if (res.cancelled) return new InferenceError('CANCELLED', 'Request cancelled');
      const parsed = parseModelJson(res.content, translateOutput);
      const byId = new Map<number, { translation: string; alternatives: string[] }>();
      for (const t of parsed.translations) {
        const k = indices.find((i) => LOCAL_ID(i) === t.id.trim());
        if (k !== undefined && !byId.has(k)) byId.set(k, { translation: t.translation, alternatives: t.alternatives ?? [] });
      }
      return byId;
    } catch (err) {
      if (err instanceof GenerationFailure || err instanceof InferenceError) return toInferenceError(err);
      return 'invalid';
    }
  }

  function accept(k: number, entry: { translation: string; alternatives: string[] }): string | null {
    const p = prepared[k]!;
    const line = p.lines[0]!;
    const r = finishLine(line, entry.translation);
    const issues = [...r.issues];
    const breaks = (s: string) => (s.match(/\r\n|[\n\r\u2028\u2029]/g) ?? []).length;
    if (r.valid && breaks(r.text) !== breaks(p.text)) {
      issues.push({ code: 'LINE_BREAKS_MISMATCH', severity: 'error', message: `The source has ${breaks(p.text)} line break(s), the translation ${breaks(r.text)}` });
    }
    if (issues.some((i) => i.severity === 'error')) return issues.map((i) => i.message).join('; ');
    const qa = qaIssues(task, p.text, r.text, cand.sourceCode, cand.targetCode, task.glossary, config);
    const alternatives = entry.alternatives
      .map((a) => finishLine(line, a))
      .filter((a) => a.valid && a.text !== r.text && breaks(a.text) === breaks(p.text))
      .map((a) => a.text)
      .slice(0, task.alternatives);
    done.set(k, resultFrom(p, cand, r.text, 'placeholders', qa, { cached: false, alternatives }, task.target.code));
    return null;
  }

  // Batches by count and size.
  const pendingIdx = prepared.map((_, k) => k).filter((k) => !done.has(k));
  const batches: number[][] = [];
  let cur: number[] = [];
  let size = 0;
  for (const k of pendingIdx) {
    const len = prepared[k]!.text.length;
    if (cur.length && (cur.length >= rt.limits.llmBatchSize || size + len > rt.limits.llmBatchChars)) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(k);
    size += len;
  }
  if (cur.length) batches.push(cur);

  for (const batch of batches) {
    const res = await call(batch);
    if (res instanceof InferenceError) {
      if (res.code === 'CANCELLED') throw res;
      for (const k of batch) out.engineErrors.set(items[k]!.index, res);
      continue;
    }
    for (const k of batch) {
      const entry = res === 'invalid' ? undefined : res.get(k);
      if (!entry) {
        retry.set(k, 'Your previous answer had no translation for this segment.');
        continue;
      }
      const problem = accept(k, entry);
      if (problem) retry.set(k, problem);
    }
  }

  // One retry per failed segment, alone, with the validator's feedback.
  for (const [k, problem] of retry) {
    const res = await call(
      [k],
      `Your previous translation of this segment was rejected: ${problem}. Translate it again and copy every <xN>, </xN> and <xN/> placeholder exactly once.`,
    );
    if (res instanceof InferenceError) {
      if (res.code === 'CANCELLED') throw res;
      out.engineErrors.set(items[k]!.index, res);
      continue;
    }
    const entry = res === 'invalid' ? undefined : res.get(k);
    const again = entry ? accept(k, entry) : 'The model returned no usable translation';
    if (again) {
      const p = prepared[k]!;
      const issues: ValidationIssue[] = [{ code: entry ? 'TAG_VALIDATION_FAILED' : 'LLM_OUTPUT_INVALID', severity: 'error', message: again }];
      done.set(k, {
        ...resultFrom(p, cand, '', 'placeholders', issues, { cached: false, alternatives: [] }, task.target.code),
        error: { code: entry ? 'TAG_VALIDATION_FAILED' : 'LLM_OUTPUT_INVALID', message: again },
      });
    }
  }

  for (const [k, r] of done) out.results.set(items[k]!.index, r);
  await markTmUsed(rt.db, usedTm);
  return out;
}
