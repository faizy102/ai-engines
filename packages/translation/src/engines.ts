import { InferenceError, type InferenceTarget } from '@xy/ai-core';
import type { AiModel, AiProvider, MtModel, Prisma, TranslationRoute } from '@xy/database';
import { modelUsability, visibleTo, type ModelWithProvider } from '@xy/platform';
import type { EngineChoice, EngineDto } from '@xy/shared';
import { canonicalList, matchLanguage, tryNormalizeLanguage, type NormalizedLanguage } from './languages';
import { translateGemmaPrompt } from './prompts';
import { loadLlmLanguages, loadSettings, type EffectiveSettings, type TranslationRuntime } from './runtime';

/**
 * Translation engines and language-pair routing.
 *
 * An engine is either an MT model (a CTranslate2 model in the xy-translate service, or a
 * TranslateGemma model served by Ollama) or an LLM (any chat model the organization may use).
 * For a language pair, candidates are ordered by: an explicit `model`, then organization
 * routes, then platform routes, then automatic choice (bilingual OPUS-MT for the exact pair,
 * then many-to-many MT, then the default LLM, or LLM first when the organization prefers it).
 * Later candidates are fallbacks when an engine is down.
 */

export type MtRow = MtModel & { aiModel: (AiModel & { provider: AiProvider }) | null };

export interface EngineInfo {
  type: 'MT' | 'LLM';
  /** MT model id or LLM alias; what clients pass as `model`. */
  id: string;
  family: string;
  name: string;
  version: string | null;
  license: string | null;
  commercialUse: boolean | null;
  selfHosted: boolean;
  languages: ReadonlySet<string>;
  pairs: Array<{ source: string; target: string }> | null;
  sizeBytes: number | null;
  available: boolean;
  reason: string | null;
  mt?: MtRow;
  llm?: ModelWithProvider;
}

export interface EngineContext {
  organizationId: string;
  engines: EngineInfo[];
  routes: TranslationRoute[];
  settings: EffectiveSettings;
  orgDefaultModelId: string | null;
  defaultChatAlias: string;
}

export const CT2_FAMILIES = new Set(['M2M100', 'OPUS_MT', 'NLLB']);
const FAMILY_ORDER = ['OPUS_MT', 'M2M100', 'TRANSLATEGEMMA', 'NLLB'];
export const isTranslateGemma = (name: string) => /translategemma/i.test(name);

export function mtVersion(m: Pick<MtModel, 'version' | 'revision'>): string {
  return `r${m.version}${m.revision ? `-${m.revision.slice(0, 10)}` : ''}`;
}

function parsePairs(raw: Prisma.JsonValue | null): Array<{ source: string; target: string }> | null {
  if (!Array.isArray(raw)) return null;
  const out: Array<{ source: string; target: string }> = [];
  for (const p of raw) {
    if (p && typeof p === 'object' && !Array.isArray(p) && typeof p.source === 'string' && typeof p.target === 'string') {
      out.push({ source: p.source, target: p.target });
    }
  }
  return out;
}

export function mtAvailability(rt: TranslationRuntime, m: MtRow, org: { allowExternalProviders: boolean } | null): string | null {
  if (m.status === 'INSTALLING') return 'Installing';
  if (m.status === 'FAILED') return 'Installation failed';
  if (m.status === 'MISSING') return 'No longer installed in the translation service';
  if (!m.licenseAcknowledgedAt) return 'License review pending (platform administrator)';
  if (m.commercialUse === false && !rt.allowNonCommercialModels) return `Non-commercial license (${m.license ?? 'unknown'})`;
  if (!m.isEnabled) return 'Disabled by the platform administrator';
  if (m.family === 'TRANSLATEGEMMA') {
    if (!m.aiModel) return 'The Ollama model is missing';
    if (org) {
      const u = modelUsability(m.aiModel, org, 'chat');
      if (!u.usable) return u.reason;
    }
    return null;
  }
  if (!rt.mt) return 'The translation service is not configured (TRANSLATE_BASE_URL)';
  return null;
}

export async function loadMtRows(rt: TranslationRuntime): Promise<MtRow[]> {
  return rt.db.mtModel.findMany({ include: { aiModel: { include: { provider: true } } }, orderBy: [{ family: 'asc' }, { id: 'asc' }] });
}

export async function loadEngineContext(rt: TranslationRuntime, organizationId: string, defaultChatAlias: string): Promise<EngineContext> {
  const { db } = rt;
  const [org, mtRows, llmRows, llmLanguages, routes, settings] = await Promise.all([
    db.organization.findUnique({ where: { id: organizationId }, select: { allowExternalProviders: true, defaultModelId: true } }),
    loadMtRows(rt),
    db.aiModel.findMany({
      where: { ...visibleTo(organizationId), capabilities: { has: 'chat' } },
      include: { provider: true },
      orderBy: { alias: 'asc' },
    }),
    loadLlmLanguages(db),
    db.translationRoute.findMany({
      where: { isEnabled: true, OR: [{ organizationId }, { organizationId: null }] },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    }),
    loadSettings(db, organizationId),
  ]);
  if (!org) throw new InferenceError('NOT_FOUND', 'Organization not found');

  const engines: EngineInfo[] = [];
  for (const m of mtRows) {
    const reason = mtAvailability(rt, m, org);
    engines.push({
      type: 'MT',
      id: m.id,
      family: m.family,
      name: m.displayName,
      version: mtVersion(m),
      license: m.license,
      commercialUse: m.commercialUse,
      selfHosted: m.aiModel ? m.aiModel.provider.isSelfHosted : true,
      languages: new Set(m.languages),
      pairs: parsePairs(m.pairs),
      sizeBytes: m.sizeBytes !== null ? Number(m.sizeBytes) : null,
      available: reason === null,
      reason,
      mt: m,
    });
  }
  const llmLangSet = new Set(canonicalList(llmLanguages));
  for (const m of llmRows) {
    if (isTranslateGemma(m.name)) continue;
    const u = modelUsability(m, org, 'chat');
    engines.push({
      type: 'LLM',
      id: m.alias,
      family: 'LLM',
      name: m.displayName,
      version: m.name,
      license: null,
      commercialUse: null,
      selfHosted: m.provider.isSelfHosted,
      languages: llmLangSet,
      pairs: null,
      sizeBytes: m.sizeBytes !== null ? Number(m.sizeBytes) : null,
      available: u.usable,
      reason: u.reason,
      llm: m,
    });
  }
  return { organizationId, engines, routes, settings, orgDefaultModelId: org.defaultModelId, defaultChatAlias };
}

export function engineDto(e: EngineInfo): EngineDto {
  return {
    id: e.id,
    type: e.type,
    family: e.family,
    name: e.name,
    version: e.version,
    license: e.license,
    commercial_use: e.commercialUse,
    self_hosted: e.selfHosted,
    languages: [...e.languages].sort(),
    pairs: e.pairs,
    available: e.available,
    unavailable_reason: e.reason,
  };
}

// ---------------------------------------------------------------- pair support

export interface PairCodes {
  sourceCode: string;
  targetCode: string;
}

/** The engine's own codes for a pair, or null when it cannot translate it. */
export function pairCodes(e: EngineInfo, source: NormalizedLanguage, target: NormalizedLanguage): PairCodes | null {
  if (e.pairs) {
    for (const p of e.pairs) {
      if (target.targetCandidates.includes(p.target) && source.sourceCandidates.includes(p.source)) {
        return { sourceCode: p.source, targetCode: p.target };
      }
    }
    return null;
  }
  const t = matchLanguage(target.targetCandidates, e.languages);
  const s = matchLanguage(source.sourceCandidates, e.languages);
  if (!t || !s || s === t) return null;
  return { sourceCode: s, targetCode: t };
}

/** Whether the engine can produce this target language from some source. */
export function supportsTarget(e: EngineInfo, target: NormalizedLanguage): boolean {
  if (e.pairs) return e.pairs.some((p) => target.targetCandidates.includes(p.target));
  return matchLanguage(target.targetCandidates, e.languages) !== null;
}

export interface Candidate extends PairCodes {
  engine: EngineInfo;
  via: 'explicit' | 'route' | 'auto';
  routeId: string | null;
}

function autoMt(ctx: EngineContext, source: NormalizedLanguage, target: NormalizedLanguage): Candidate[] {
  const out: Array<Candidate & { rank: number }> = [];
  for (const e of ctx.engines) {
    if (e.type !== 'MT' || !e.available) continue;
    const codes = pairCodes(e, source, target);
    if (!codes) continue;
    const familyRank = FAMILY_ORDER.indexOf(e.family);
    out.push({ ...codes, engine: e, via: 'auto', routeId: null, rank: (familyRank === -1 ? 9 : familyRank) * 1e12 + (e.sizeBytes ?? 1e11) });
  }
  return out.sort((a, b) => a.rank - b.rank).map(({ rank: _rank, ...c }) => c);
}

export function defaultLlm(ctx: EngineContext): EngineInfo | null {
  const llms = ctx.engines.filter((e) => e.type === 'LLM' && e.available);
  const byModelId = (id: string | null) => (id ? llms.find((e) => e.llm?.id === id) : undefined);
  return (
    byModelId(ctx.settings.defaultLlmModelId) ??
    byModelId(ctx.orgDefaultModelId) ??
    llms.find((e) => e.id === ctx.defaultChatAlias) ??
    llms.find((e) => e.selfHosted) ??
    llms[0] ??
    null
  );
}

function llmCandidate(ctx: EngineContext, e: EngineInfo | null, source: NormalizedLanguage, target: NormalizedLanguage, via: Candidate['via'], routeId: string | null): Candidate | null {
  if (!e || !e.available) return null;
  const codes = pairCodes(e, source, target);
  return codes ? { ...codes, engine: e, via, routeId } : null;
}

function routeMatches(route: string, lang: NormalizedLanguage, role: 'source' | 'target'): boolean {
  if (route === '*') return true;
  return (role === 'source' ? lang.sourceCandidates : lang.targetCandidates).includes(route);
}

export function findEngine(ctx: EngineContext, ref: string, type?: 'MT' | 'LLM'): EngineInfo | undefined {
  return ctx.engines.find((e) => (!type || e.type === type) && (e.id === ref || e.llm?.id === ref || e.llm?.name === ref));
}

/**
 * Ordered engines for a pair. Throws for an explicit model that cannot serve the request;
 * returns [] when nothing can translate the pair.
 */
export function resolveCandidates(
  ctx: EngineContext,
  req: { source: NormalizedLanguage; target: NormalizedLanguage; engine: EngineChoice; model?: string | null },
): Candidate[] {
  const { source, target } = req;
  const wantType = req.engine === 'mt' ? 'MT' : req.engine === 'llm' ? 'LLM' : undefined;

  if (req.model) {
    const e = findEngine(ctx, req.model, wantType);
    if (!e) {
      const other = findEngine(ctx, req.model);
      if (other) throw new InferenceError('BAD_REQUEST', `"${req.model}" is ${other.type === 'MT' ? 'an MT model' : 'an LLM'}; it cannot be used with engine "${req.engine}"`);
      throw new InferenceError('MODEL_NOT_FOUND', `Translation engine "${req.model}" was not found`);
    }
    if (!e.available) throw new InferenceError('MODEL_UNAVAILABLE', `${e.name}: ${e.reason ?? 'unavailable'}`);
    const codes = pairCodes(e, source, target);
    if (!codes) {
      throw new InferenceError('UNSUPPORTED_LANGUAGE_PAIR', `${e.name} does not translate ${source.name} (${source.code}) to ${target.name} (${target.code})`);
    }
    return [{ ...codes, engine: e, via: 'explicit', routeId: null }];
  }

  const out: Candidate[] = [];
  const push = (c: Candidate | null) => {
    if (c && !out.some((o) => o.engine.type === c.engine.type && o.engine.id === c.engine.id)) out.push(c);
  };

  // Routes: organization before platform; within each, exact target > exact source > wildcards.
  const specificity = (r: TranslationRoute) => (r.targetLang !== '*' ? 2 : 0) + (r.sourceLang !== '*' ? 1 : 0);
  const routes = ctx.routes
    .filter((r) => routeMatches(r.sourceLang, source, 'source') && routeMatches(r.targetLang, target, 'target'))
    .filter((r) => !wantType || r.engine === wantType)
    .sort((a, b) => Number(b.organizationId !== null) - Number(a.organizationId !== null) || specificity(b) - specificity(a) || a.priority - b.priority);
  for (const r of routes) {
    if (r.engine === 'MT') {
      if (r.model) {
        const e = findEngine(ctx, r.model, 'MT');
        const codes = e?.available ? pairCodes(e, source, target) : null;
        if (e && codes) push({ ...codes, engine: e, via: 'route', routeId: r.id });
      } else {
        for (const c of autoMt(ctx, source, target)) push({ ...c, via: 'route', routeId: r.id });
      }
    } else {
      const e = r.model ? findEngine(ctx, r.model, 'LLM') : defaultLlm(ctx);
      push(llmCandidate(ctx, e ?? null, source, target, 'route', r.id));
    }
  }

  const mtAuto = () => autoMt(ctx, source, target).forEach(push);
  const llmAuto = () => push(llmCandidate(ctx, defaultLlm(ctx), source, target, 'auto', null));
  if (req.engine === 'mt') mtAuto();
  else if (req.engine === 'llm') llmAuto();
  else if (ctx.settings.defaultEngine === 'llm') {
    llmAuto();
    mtAuto();
  } else {
    mtAuto();
    llmAuto();
  }
  return out;
}

/** Validates a route's language fields: "*" or a normalizable code (stored canonical). */
export function normalizeRouteLang(value: string): string | null {
  if (value.trim() === '*') return '*';
  return tryNormalizeLanguage(value)?.code ?? null;
}

// ---------------------------------------------------------------- MT engines

export interface MtOutput {
  text: string;
  alternatives: string[];
  /** The engine stopped before the end of the input (token limit): never use the text as is. */
  truncated?: boolean;
}

export interface MtCallResult {
  outputs: MtOutput[];
  inputTokens: number;
  outputTokens: number;
  queueMs: number;
  durationMs: number;
}

export interface MtCallOptions {
  beamSize?: number;
  alternatives: number;
  priority: number;
  signal?: AbortSignal;
}

export interface MtEngine {
  readonly id: string;
  readonly version: string;
  translate(texts: string[], sourceCode: string, targetCode: string, options: MtCallOptions): Promise<MtCallResult>;
}

/** A CTranslate2 model in the xy-translate service. Each call holds one scheduler slot. */
class Ct2Engine implements MtEngine {
  readonly id: string;
  readonly version: string;

  constructor(
    private readonly rt: TranslationRuntime,
    row: MtRow,
  ) {
    this.id = row.id;
    this.version = mtVersion(row);
  }

  async translate(texts: string[], sourceCode: string, targetCode: string, o: MtCallOptions): Promise<MtCallResult> {
    const mt = this.rt.mt;
    if (!mt) throw new InferenceError('TRANSLATION_SERVICE_UNAVAILABLE', 'The translation service is not configured');
    const lease = await this.rt.scheduler.acquire({
      pool: this.rt.mtPool,
      priority: o.priority,
      maxQueueSize: this.rt.limits.maxQueueSize,
      maxWaitMs: this.rt.limits.maxQueueWaitMs,
      signal: o.signal,
    });
    const start = Date.now();
    try {
      const res = await mt.translate(
        {
          model: this.id,
          source_lang: sourceCode,
          target_lang: targetCode,
          segments: texts,
          beam_size: o.alternatives ? Math.max(o.beamSize ?? 2, o.alternatives + 1) : o.beamSize,
          num_hypotheses: o.alternatives ? o.alternatives + 1 : undefined,
        },
        o.signal,
      );
      if (res.translations.length !== texts.length) {
        throw new InferenceError('PROVIDER_ERROR', `Translation service returned ${res.translations.length} results for ${texts.length} segments`, { retryable: true });
      }
      return {
        outputs: res.translations.map((t) => ({ text: t.text, alternatives: t.alternatives ?? [], truncated: t.truncated === true })),
        inputTokens: res.usage?.input_tokens ?? 0,
        outputTokens: res.usage?.output_tokens ?? 0,
        queueMs: lease.waitedMs,
        durationMs: Date.now() - start,
      };
    } finally {
      await lease.release();
    }
  }
}

/**
 * TranslateGemma served by Ollama, through the inference gateway (which takes the scheduler
 * slot). One request per text with the model's published prompt format.
 */
class TranslateGemmaEngine implements MtEngine {
  readonly id: string;
  readonly version: string;
  private readonly target: InferenceTarget;

  constructor(
    private readonly rt: TranslationRuntime,
    row: MtRow,
  ) {
    if (!row.aiModel) throw new InferenceError('MODEL_UNAVAILABLE', `${row.displayName}: the Ollama model is missing`);
    this.id = row.id;
    this.version = row.aiModel.name;
    this.target = rt.router.toTarget(row.aiModel);
  }

  async translate(texts: string[], sourceCode: string, targetCode: string, o: MtCallOptions): Promise<MtCallResult> {
    const outputs: MtOutput[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let queueMs = 0;
    const start = Date.now();
    for (const text of texts) {
      const res = await this.rt.gateway.generate({
        targets: [this.target],
        messages: [{ role: 'user', content: translateGemmaPrompt(sourceCode, targetCode, text) }],
        params: { temperature: 0, maxOutputTokens: Math.min(this.target.maxOutputTokens, Math.ceil(text.length * 1.5) + 64) },
        priority: o.priority,
        signal: o.signal,
      });
      if (res.cancelled) throw new InferenceError('CANCELLED', 'Request cancelled');
      outputs.push({ text: res.content.trim(), alternatives: [], truncated: res.finishReason === 'length' });
      inputTokens += res.inputTokens;
      outputTokens += res.outputTokens;
      queueMs += res.queueWaitMs;
    }
    return { outputs, inputTokens, outputTokens, queueMs, durationMs: Date.now() - start };
  }
}

export function mtEngineFor(rt: TranslationRuntime, e: EngineInfo): MtEngine {
  if (!e.mt) throw new InferenceError('INTERNAL_ERROR', `${e.id} is not an MT engine`);
  return e.mt.family === 'TRANSLATEGEMMA' ? new TranslateGemmaEngine(rt, e.mt) : new Ct2Engine(rt, e.mt);
}
