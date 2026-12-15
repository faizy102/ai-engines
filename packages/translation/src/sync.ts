import { Prisma } from '@xy/database';
import { CT2_FAMILIES, isTranslateGemma } from './engines';
import { canonicalList, TRANSLATEGEMMA_LANGUAGES, tryNormalizeLanguage } from './languages';
import type { ServiceModel } from './mt-client';
import type { TranslationRuntime } from './runtime';

/**
 * Keeps the mt_models table in step with what is actually installed:
 * - CTranslate2 models reported by the xy-translate service (new models start disabled and
 *   need a license acknowledgement; a changed upstream revision bumps `version`, which
 *   invalidates cached translations);
 * - TranslateGemma models among the platform's Ollama models.
 */

export interface SyncResult {
  serviceReachable: boolean;
  added: string[];
  updated: string[];
  missing: string[];
  error?: string;
}

const FAMILY_MAP: Record<string, string> = { m2m100: 'M2M100', opus_mt: 'OPUS_MT', 'opus-mt': 'OPUS_MT', marian: 'OPUS_MT', nllb: 'NLLB' };

function family(raw: string): string {
  const k = raw.toLowerCase();
  return FAMILY_MAP[k] ?? raw.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function pairsOf(m: ServiceModel): Array<{ source: string; target: string }> | null {
  if (!m.pairs) return null;
  const out: Array<{ source: string; target: string }> = [];
  for (const p of m.pairs) {
    const s = tryNormalizeLanguage(p.source)?.code ?? p.source;
    const t = tryNormalizeLanguage(p.target)?.code ?? p.target;
    if (!out.some((o) => o.source === s && o.target === t)) out.push({ source: s, target: t });
  }
  return out;
}

const STATUS: Record<ServiceModel['status'], 'INSTALLED' | 'INSTALLING' | 'FAILED'> = { installed: 'INSTALLED', installing: 'INSTALLING', failed: 'FAILED' };

export async function syncMtModels(rt: TranslationRuntime): Promise<SyncResult> {
  const { db } = rt;
  const result: SyncResult = { serviceReachable: false, added: [], updated: [], missing: [] };
  const now = new Date();

  if (rt.mt) {
    let models: ServiceModel[] | null = null;
    try {
      models = await rt.mt.models();
      result.serviceReachable = true;
    } catch (err) {
      result.error = (err as Error).message;
    }
    if (models) {
      const existing = new Map((await db.mtModel.findMany({ where: { family: { in: [...CT2_FAMILIES] } } })).map((m) => [m.id, m]));
      for (const m of models) {
        const fam = family(m.family);
        const pairs = pairsOf(m);
        const data = {
          family: fam,
          displayName: m.name || m.id,
          repo: m.repo,
          license: m.license,
          commercialUse: m.commercial_use,
          languages: canonicalList(m.languages),
          pairs: (pairs ?? undefined) as Prisma.InputJsonValue | undefined,
          sizeBytes: m.size_bytes !== null ? BigInt(m.size_bytes) : null,
          status: STATUS[m.status] ?? 'FAILED',
          error: m.error?.slice(0, 1000) ?? null,
          installedAt: m.installed_at ? new Date(m.installed_at) : null,
          lastSyncedAt: now,
        };
        const prev = existing.get(m.id);
        if (!prev) {
          await db.mtModel.create({ data: { id: m.id, ...data, revision: m.revision, isEnabled: false } });
          result.added.push(m.id);
          continue;
        }
        existing.delete(m.id);
        const revisionChanged = !!m.revision && !!prev.revision && m.revision !== prev.revision;
        const licenseChanged = (prev.license ?? null) !== (m.license ?? null);
        await db.mtModel.update({
          where: { id: m.id },
          data: {
            ...data,
            pairs: pairs ? (pairs as Prisma.InputJsonValue) : Prisma.DbNull,
            revision: m.revision ?? prev.revision,
            ...(revisionChanged ? { version: { increment: 1 } } : {}),
            // A different license needs a new review.
            ...(licenseChanged ? { licenseAcknowledgedAt: null, licenseAcknowledgedById: null, isEnabled: false } : {}),
          },
        });
        if (revisionChanged || licenseChanged || prev.status !== data.status) result.updated.push(m.id);
      }
      for (const gone of existing.values()) {
        if (gone.status === 'MISSING') continue;
        if (gone.status === 'INSTALLING') continue; // queued in our worker, not yet known to the service
        await db.mtModel.update({ where: { id: gone.id }, data: { status: 'MISSING', lastSyncedAt: now } });
        result.missing.push(gone.id);
      }
    }
  }

  // TranslateGemma via Ollama (platform-level models only).
  const gemmas = (await db.aiModel.findMany({ where: { organizationId: null }, include: { provider: true } })).filter((m) => isTranslateGemma(m.name));
  const existingGemma = new Map((await db.mtModel.findMany({ where: { family: 'TRANSLATEGEMMA' } })).map((m) => [m.id, m]));
  for (const m of gemmas) {
    const id = m.name.toLowerCase().slice(0, 120);
    const status = m.status === 'AVAILABLE' ? 'INSTALLED' : 'MISSING';
    const data = {
      family: 'TRANSLATEGEMMA',
      displayName: m.displayName || `TranslateGemma ${m.name.split(':')[1] ?? ''}`.trim(),
      repo: m.name,
      license: 'gemma',
      languages: canonicalList([...TRANSLATEGEMMA_LANGUAGES]),
      sizeBytes: m.sizeBytes,
      status: status as 'INSTALLED' | 'MISSING',
      aiModelId: m.id,
      lastSyncedAt: now,
    };
    const prev = existingGemma.get(id);
    existingGemma.delete(id);
    if (!prev) {
      // Gemma terms allow commercial use subject to the prohibited-use policy: needs review.
      await db.mtModel.create({ data: { id, ...data, commercialUse: null, isEnabled: false, installedAt: now } });
      result.added.push(id);
    } else {
      await db.mtModel.update({ where: { id }, data });
      if (prev.status !== status) result.updated.push(id);
    }
  }
  for (const gone of existingGemma.values()) {
    if (gone.status === 'MISSING') continue;
    await db.mtModel.update({ where: { id: gone.id }, data: { status: 'MISSING', aiModelId: null, lastSyncedAt: now } });
    result.missing.push(gone.id);
  }
  return result;
}
