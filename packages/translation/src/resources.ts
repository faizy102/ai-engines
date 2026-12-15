import { createHash } from 'node:crypto';
import { InferenceError } from '@xy/ai-core';
import { Prisma, type Database, type TmOrigin } from '@xy/database';
import type { GlossaryEntryInput } from '@xy/shared';
import { tryNormalizeLanguage, type NormalizedLanguage } from './languages';
import type { GlossaryTermSpec } from './protect';

// ---------------------------------------------------------------- glossary

/**
 * Merges a stored glossary (by id, organization-scoped) with inline entries; inline entries
 * win for the same source term. A stored glossary must be for the request's language pair.
 */
export async function loadGlossary(
  db: Database,
  organizationId: string,
  input: { glossaryId?: string | null; inline?: readonly GlossaryEntryInput[] | null; source: NormalizedLanguage | null; target: NormalizedLanguage },
): Promise<GlossaryTermSpec[]> {
  const terms = new Map<string, GlossaryTermSpec>();
  if (input.glossaryId) {
    const g = await db.glossary.findFirst({ where: { id: input.glossaryId, organizationId }, include: { terms: true } });
    if (!g) throw new InferenceError('NOT_FOUND', 'Glossary not found');
    const base = (c: string) => c.split('-')[0]!.toLowerCase();
    if (base(g.targetLang) !== input.target.language || (input.source && base(g.sourceLang) !== input.source.language)) {
      throw new InferenceError('BAD_REQUEST', `Glossary "${g.name}" is for ${g.sourceLang} → ${g.targetLang}`);
    }
    for (const t of g.terms) {
      terms.set(t.sourceTerm, { source: t.sourceTerm, target: t.targetTerm, doNotTranslate: t.doNotTranslate, caseSensitive: t.caseSensitive });
    }
  }
  for (const t of input.inline ?? []) {
    if (t.target_lang && !forTarget(t.target_lang, input.target)) continue;
    terms.set(t.source, { source: t.source, target: t.do_not_translate ? t.source : t.target, doNotTranslate: t.do_not_translate, caseSensitive: t.case_sensitive });
  }
  return [...terms.values()].filter((t) => t.doNotTranslate || t.target.trim().length > 0);
}

/** "de" applies to every German target; "pt-BR" only to pt-BR. */
function forTarget(code: string, target: NormalizedLanguage): boolean {
  const lang = tryNormalizeLanguage(code);
  if (!lang) return false;
  return lang.code === target.code || (lang.code === lang.language && lang.language === target.language);
}

// ---------------------------------------------------------------- translation memory

export function tmHash(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex');
}

export interface TmMatch {
  id: string;
  sourceText: string;
  targetText: string;
  score: number;
}

/**
 * Exact (hash) and fuzzy (pg_trgm similarity, GIN-indexed `%` operator) matches. Scores are
 * trigram similarity 0–1, not edit-distance percentages as in CAT tools.
 */
export async function findTmMatches(
  db: Database,
  organizationId: string,
  sourceLangs: readonly string[],
  targetLangs: readonly string[],
  text: string,
  minScore: number,
  limit: number,
): Promise<TmMatch[]> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const rows = await db.$queryRaw<Array<{ id: string; source_text: string; target_text: string; score: number }>>`
    SELECT id, source_text, target_text,
           CASE WHEN source_hash = ${tmHash(trimmed)} THEN 1.0 ELSE similarity(source_text, ${trimmed}) END AS score
    FROM translation_memory
    WHERE organization_id = ${organizationId}::uuid
      AND source_lang = ANY(${[...sourceLangs]}::text[])
      AND target_lang = ANY(${[...targetLangs]}::text[])
      AND (source_hash = ${tmHash(trimmed)} OR source_text % ${trimmed})
    ORDER BY score DESC
    LIMIT ${limit}`;
  return rows
    .map((r) => ({ id: r.id, sourceText: r.source_text, targetText: r.target_text, score: Math.round(Number(r.score) * 1000) / 1000 }))
    .filter((r) => r.score >= minScore);
}

export async function markTmUsed(db: Database, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.translationMemoryEntry.updateMany({ where: { id: { in: [...ids] } }, data: { usageCount: { increment: 1 } } }).catch(() => undefined);
}

export async function saveToTm(
  db: Database,
  organizationId: string,
  entries: ReadonlyArray<{ sourceLang: string; targetLang: string; sourceText: string; targetText: string }>,
  origin: TmOrigin,
  domain?: string | null,
): Promise<number> {
  let n = 0;
  for (const e of entries) {
    if (!e.sourceText.trim() || !e.targetText.trim()) continue;
    const sourceHash = tmHash(e.sourceText);
    await db.translationMemoryEntry.upsert({
      where: { organizationId_sourceLang_targetLang_sourceHash: { organizationId, sourceLang: e.sourceLang, targetLang: e.targetLang, sourceHash } },
      create: { organizationId, sourceLang: e.sourceLang, targetLang: e.targetLang, sourceText: e.sourceText, targetText: e.targetText, sourceHash, origin, domain: domain ?? null },
      update: { targetText: e.targetText, domain: domain ?? undefined },
    });
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- cache

/** Raw engine output (with sentinels) keyed by everything that changes it. */
export function cacheKey(parts: { model: string; version: string; source: string; target: string; text: string; beam: number | null }): string {
  return createHash('sha256').update(JSON.stringify([parts.model, parts.version, parts.source, parts.target, parts.beam, parts.text])).digest('hex');
}

export async function cacheGet(db: Database, organizationId: string, keys: readonly string[], ttlDays: number): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const since = new Date(Date.now() - ttlDays * 86_400_000);
  for (let i = 0; i < keys.length; i += 500) {
    const rows = await db.translationCacheEntry.findMany({
      where: { organizationId, keyHash: { in: keys.slice(i, i + 500) }, createdAt: { gte: since } },
      select: { keyHash: true, translation: true },
    });
    for (const r of rows) out.set(r.keyHash, r.translation);
  }
  if (out.size > 0) {
    void db.translationCacheEntry
      .updateMany({ where: { organizationId, keyHash: { in: [...out.keys()] } }, data: { hits: { increment: 1 }, lastHitAt: new Date() } })
      .catch(() => undefined);
  }
  return out;
}

export async function cachePut(
  db: Database,
  organizationId: string,
  entries: ReadonlyArray<{ key: string; model: string; version: string; source: string; target: string; translation: string }>,
): Promise<void> {
  if (entries.length === 0) return;
  await db.translationCacheEntry
    .createMany({
      skipDuplicates: true,
      data: entries.map((e) => ({
        organizationId,
        keyHash: e.key,
        model: e.model.slice(0, 200),
        modelVersion: e.version.slice(0, 80),
        sourceLang: e.source,
        targetLang: e.target,
        translation: e.translation,
      })),
    })
    .catch(() => undefined);
}

export const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
