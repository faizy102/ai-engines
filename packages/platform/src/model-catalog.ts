import { InferenceError, type InferenceTarget, type ProviderAdapter } from '@xy/ai-core';
import type { AiModel, AiProvider, Database, Prisma } from '@xy/database';
import type { ModelCapability, ModelSettingsDto } from '@xy/shared';
import { adapterForProvider, poolForProvider, type ProviderRuntimeOptions } from './provider-runtime';

export type ModelWithProvider = AiModel & { provider: AiProvider };

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function parseModelSettings(raw: Prisma.JsonValue | null | undefined): ModelSettingsDto {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    reasoning: obj.reasoning === true,
    keepAlive: typeof obj.keepAlive === 'string' ? obj.keepAlive : null,
    temperature: typeof obj.temperature === 'number' ? obj.temperature : null,
  };
}

// ---------------------------------------------------------------------------
// Usability and data policy
// ---------------------------------------------------------------------------

export interface Usability {
  usable: boolean;
  reason: string | null;
}

export function modelUsability(
  model: ModelWithProvider,
  org: { allowExternalProviders: boolean },
  capability?: ModelCapability,
): Usability {
  if (!model.provider.isEnabled) return { usable: false, reason: 'Provider is disabled' };
  if (!model.isEnabled) return { usable: false, reason: 'Model is disabled' };
  if (model.status === 'NOT_INSTALLED') return { usable: false, reason: 'Model is not installed' };
  if (model.status !== 'AVAILABLE') return { usable: false, reason: 'Model is unavailable' };
  if (capability && !model.capabilities.includes(capability)) {
    return { usable: false, reason: `Model does not support ${capability}` };
  }
  if (!model.provider.isSelfHosted && !org.allowExternalProviders) {
    return {
      usable: false,
      reason: 'External providers are disabled for this organization (data stays on self-hosted models)',
    };
  }
  return { usable: true, reason: null };
}

/** Rows visible to an organization: its own plus platform-wide ones. */
export function visibleTo(organizationId: string) {
  return { OR: [{ organizationId }, { organizationId: null }] } satisfies Prisma.AiModelWhereInput;
}

// ---------------------------------------------------------------------------
// Discovery sync
// ---------------------------------------------------------------------------

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'provider'
  );
}

export async function uniqueAlias(
  db: Database,
  desired: string,
  scope: { organizationId: string | null; providerName: string },
  excludeModelId?: string,
): Promise<string> {
  const taken = async (alias: string) =>
    (await db.aiModel.count({
      where: {
        alias,
        organizationId: scope.organizationId,
        ...(excludeModelId ? { NOT: { id: excludeModelId } } : {}),
      },
    })) > 0;
  const clean = desired.replace(/[^A-Za-z0-9._:\/-]/g, '-').slice(0, 110);
  if (!(await taken(clean))) return clean;
  const prefixed = `${slug(scope.providerName)}/${clean}`.slice(0, 115);
  if (!(await taken(prefixed))) return prefixed;
  for (let i = 2; i < 100; i++) {
    const candidate = `${prefixed}-${i}`;
    if (!(await taken(candidate))) return candidate;
  }
  throw new Error('Could not allocate a unique model alias');
}

export interface SyncOptions {
  defaultContextWindow: number;
  defaultMaxOutputTokens: number;
}

export interface SyncResult {
  added: number;
  updated: number;
  markedMissing: number;
  total: number;
}

/**
 * Reconciles the provider's model list with the catalog. Discovery facts (capabilities, size,
 * details) are refreshed; operator decisions (alias, display name, context window, costs,
 * enabled flag) are never overwritten.
 *
 * New models on self-hosted providers start enabled with a context window capped at
 * DEFAULT_CONTEXT_WINDOW (a 262k native window would exhaust RAM on CPU). New models on
 * external providers start disabled so a large remote catalog never becomes usable, or
 * billable, by accident.
 */
export async function syncProviderModels(
  db: Database,
  provider: AiProvider,
  adapter: ProviderAdapter,
  options: SyncOptions,
  signal?: AbortSignal,
): Promise<SyncResult> {
  const discovered = await adapter.listModels(signal);
  const existing = await db.aiModel.findMany({ where: { providerId: provider.id } });
  const byName = new Map(existing.map((m) => [m.name, m]));
  let added = 0;
  let updated = 0;

  for (const d of discovered) {
    const prev = byName.get(d.name);
    const details = (d.details ?? {}) as Prisma.InputJsonObject;
    if (prev) {
      await db.aiModel.update({
        where: { id: prev.id },
        data: {
          capabilities: d.capabilities,
          sizeBytes: d.sizeBytes !== undefined ? BigInt(d.sizeBytes) : prev.sizeBytes,
          details,
          status: 'AVAILABLE',
        },
      });
      updated++;
      continue;
    }
    const native = d.contextWindow ?? (typeof d.details?.nativeContextLength === 'number' ? d.details.nativeContextLength : undefined);
    const contextWindow = provider.isSelfHosted
      ? Math.min(native ?? options.defaultContextWindow, options.defaultContextWindow)
      : (native ?? 32_768);
    const maxOutputTokens = Math.min(d.maxOutputTokens ?? options.defaultMaxOutputTokens, contextWindow / 2);
    await db.aiModel.create({
      data: {
        providerId: provider.id,
        organizationId: provider.organizationId,
        name: d.name,
        alias: await uniqueAlias(db, d.name, { organizationId: provider.organizationId, providerName: provider.name }),
        displayName: d.displayName ?? d.name,
        capabilities: d.capabilities,
        contextWindow,
        maxOutputTokens: Math.max(16, Math.floor(maxOutputTokens)),
        isEnabled: provider.isSelfHosted,
        status: 'AVAILABLE',
        sizeBytes: d.sizeBytes !== undefined ? BigInt(d.sizeBytes) : null,
        details,
      },
    });
    added++;
  }

  const seen = new Set(discovered.map((d) => d.name));
  const missing = existing.filter((m) => !seen.has(m.name) && m.status === 'AVAILABLE');
  if (missing.length > 0) {
    await db.aiModel.updateMany({
      where: { id: { in: missing.map((m) => m.id) } },
      data: { status: provider.type === 'OLLAMA' ? 'NOT_INSTALLED' : 'UNAVAILABLE' },
    });
  }

  return { added, updated, markedMissing: missing.length, total: discovered.length };
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

export interface ModelRef {
  modelId?: string;
  alias?: string;
}

export interface RouterOptions extends ProviderRuntimeOptions {
  defaultChatAlias: string;
  defaultEmbeddingAlias: string;
  defaultKeepAlive: string;
  /** Fallback chain length, primary excluded. */
  maxFallbacks?: number;
}

/**
 * Resolves what the caller asked for (a model id, an alias, or nothing) into an ordered list of
 * concrete inference targets: the primary model plus usable fallbacks. Every candidate is checked
 * against the organization's data policy, so a fallback can never send confidential data to an
 * external provider the organization has not allowed.
 */
export class ModelRouter {
  constructor(
    private readonly db: Database,
    private readonly options: RouterOptions,
  ) {}

  async findVisible(organizationId: string, ref: ModelRef): Promise<ModelWithProvider | null> {
    if (ref.modelId) {
      return this.db.aiModel.findFirst({
        where: { id: ref.modelId, ...visibleTo(organizationId) },
        include: { provider: true },
      });
    }
    if (ref.alias) {
      // Organization models shadow platform models with the same alias.
      const own = await this.db.aiModel.findFirst({
        where: { alias: ref.alias, organizationId },
        include: { provider: true },
      });
      if (own) return own;
      return this.db.aiModel.findFirst({
        where: { alias: ref.alias, organizationId: null },
        include: { provider: true },
        orderBy: { createdAt: 'asc' },
      });
    }
    return null;
  }

  async resolve(organizationId: string, ref: ModelRef | null, capability: ModelCapability = 'chat'): Promise<InferenceTarget[]> {
    const org = await this.db.organization.findUnique({
      where: { id: organizationId },
      select: { allowExternalProviders: true, defaultModelId: true },
    });
    if (!org) throw new InferenceError('NOT_FOUND', 'Organization not found');

    let primary: ModelWithProvider | null = null;
    if (ref && (ref.modelId || ref.alias)) {
      primary = await this.findVisible(organizationId, ref);
      if (!primary) throw new InferenceError('MODEL_NOT_FOUND', `Model "${ref.alias ?? ref.modelId}" was not found`);
      const u = modelUsability(primary, org, capability);
      if (!u.usable) {
        const external = u.reason?.startsWith('External providers');
        throw new InferenceError(external ? 'EXTERNAL_PROVIDER_NOT_ALLOWED' : 'MODEL_UNAVAILABLE', u.reason ?? 'Model unavailable');
      }
    } else {
      primary = await this.pickDefault(organizationId, org, capability);
      if (!primary) {
        throw new InferenceError(
          'MODEL_UNAVAILABLE',
          'No usable model is configured. Ask an administrator to add a provider and enable a model.',
        );
      }
    }

    const chain: ModelWithProvider[] = [primary];
    const fallbackIds = [primary.fallbackModelId, primary.provider.fallbackModelId].filter(
      (id): id is string => !!id && id !== primary!.id,
    );
    for (const id of fallbackIds) {
      if (chain.length > (this.options.maxFallbacks ?? 2)) break;
      if (chain.some((m) => m.id === id)) continue;
      const fb = await this.findVisible(organizationId, { modelId: id });
      if (fb && modelUsability(fb, org, capability).usable) chain.push(fb);
    }
    return chain.map((m) => this.toTarget(m));
  }

  private async pickDefault(
    organizationId: string,
    org: { allowExternalProviders: boolean; defaultModelId: string | null },
    capability: ModelCapability,
  ): Promise<ModelWithProvider | null> {
    const candidates: ModelRef[] = [];
    if (capability === 'chat' && org.defaultModelId) candidates.push({ modelId: org.defaultModelId });
    candidates.push({ alias: capability === 'embeddings' ? this.options.defaultEmbeddingAlias : this.options.defaultChatAlias });
    for (const ref of candidates) {
      const m = await this.findVisible(organizationId, ref);
      if (m && modelUsability(m, org, capability).usable) return m;
    }
    // Last resort: any usable model with the capability, self-hosted first.
    const all = await this.db.aiModel.findMany({
      where: { ...visibleTo(organizationId), isEnabled: true, status: 'AVAILABLE', capabilities: { has: capability } },
      include: { provider: true },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    all.sort((a, b) => Number(b.provider.isSelfHosted) - Number(a.provider.isSelfHosted));
    return all.find((m) => modelUsability(m, org, capability).usable) ?? null;
  }

  toTarget(model: ModelWithProvider): InferenceTarget {
    const settings = parseModelSettings(model.settings);
    return {
      modelId: model.id,
      modelName: model.name,
      alias: model.alias,
      displayName: model.displayName,
      providerId: model.provider.id,
      providerName: model.provider.name,
      providerType: model.provider.type,
      isSelfHosted: model.provider.isSelfHosted,
      pool: poolForProvider(model.provider, this.options.hostConcurrency),
      adapter: adapterForProvider(model.provider, this.options),
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      reasoningCapable: model.capabilities.includes('reasoning'),
      defaults: {
        temperature: settings.temperature ?? undefined,
        reasoning: settings.reasoning,
        keepAlive: model.provider.type === 'OLLAMA' ? (settings.keepAlive ?? this.options.defaultKeepAlive) : undefined,
      },
      pricing: {
        inputPer1M: model.inputCostPer1M ? Number(model.inputCostPer1M) : null,
        outputPer1M: model.outputCostPer1M ? Number(model.outputCostPer1M) : null,
      },
    };
  }
}
