import type { FastifyBaseLogger } from 'fastify';
import { hashPassword } from '@xy/authentication';
import { adapterForProvider, syncProviderModels } from '@xy/platform';
import type { AppDeps } from '../deps';

const OLLAMA_SETTING_KEY = 'bootstrap.ollama_provider_id';

/**
 * Startup reconciliation of environment-managed infrastructure (not seed data):
 *  - OLLAMA_BASE_URL is registered as the platform "Local Ollama" provider and its models are
 *    discovered, so a fresh deployment can chat as soon as a model is pulled.
 *  - BOOTSTRAP_ADMIN_EMAIL/PASSWORD create (or promote) the first platform super admin.
 * Both are idempotent and guarded by a Redis lock so concurrent API replicas do not race.
 */
export async function bootstrapPlatform(deps: AppDeps, log: FastifyBaseLogger): Promise<void> {
  const lock = await deps.redis.set('xy:bootstrap-lock', '1', 'EX', 60, 'NX');
  if (!lock) return;
  try {
    await ensureBootstrapAdmin(deps, log);
    await ensureLocalOllama(deps, log);
  } finally {
    await deps.redis.del('xy:bootstrap-lock');
  }
}

async function ensureBootstrapAdmin(deps: AppDeps, log: FastifyBaseLogger) {
  const { BOOTSTRAP_ADMIN_EMAIL: email, BOOTSTRAP_ADMIN_PASSWORD: password } = deps.env;
  if (!email || !password) return;
  const normalized = email.toLowerCase();
  const existing = await deps.db.user.findUnique({ where: { email: normalized } });
  if (existing) {
    if (existing.platformRole !== 'SUPER_ADMIN') {
      await deps.db.user.update({ where: { id: existing.id }, data: { platformRole: 'SUPER_ADMIN' } });
      log.info({ email: normalized }, 'bootstrap: promoted existing user to super admin');
    }
    return;
  }
  if (password.length < 10) {
    log.error('bootstrap: BOOTSTRAP_ADMIN_PASSWORD must be at least 10 characters; admin not created');
    return;
  }
  await deps.db.user.create({
    data: { email: normalized, name: 'Platform Admin', passwordHash: await hashPassword(password), platformRole: 'SUPER_ADMIN' },
  });
  log.info({ email: normalized }, 'bootstrap: created platform super admin');
}

async function ensureLocalOllama(deps: AppDeps, log: FastifyBaseLogger) {
  const baseUrl = deps.env.OLLAMA_BASE_URL?.replace(/\/+$/, '');
  if (!baseUrl) return;
  const setting = await deps.db.systemSetting.findUnique({ where: { key: OLLAMA_SETTING_KEY } });
  const providerId = typeof setting?.value === 'string' ? setting.value : null;
  let provider = providerId ? await deps.db.aiProvider.findUnique({ where: { id: providerId } }) : null;

  if (!provider) {
    provider = await deps.db.aiProvider.create({
      data: {
        organizationId: null,
        name: 'Local Ollama',
        type: 'OLLAMA',
        baseUrl,
        isSelfHosted: true,
        usesHostPool: true,
        maxConcurrency: deps.env.HOST_INFERENCE_CONCURRENCY,
        // CPU inference: prompt processing alone can take tens of seconds on long contexts.
        timeoutMs: 300_000,
      },
    });
    await deps.db.systemSetting.upsert({
      where: { key: OLLAMA_SETTING_KEY },
      update: { value: provider.id },
      create: { key: OLLAMA_SETTING_KEY, value: provider.id },
    });
    log.info({ baseUrl }, 'bootstrap: registered platform Ollama provider');
  } else if (provider.baseUrl !== baseUrl) {
    provider = await deps.db.aiProvider.update({ where: { id: provider.id }, data: { baseUrl } });
    log.info({ baseUrl }, 'bootstrap: updated platform Ollama URL from environment');
  }

  try {
    const runtime = {
      keyring: deps.keyring,
      allowPrivateProviderUrls: deps.env.ALLOW_PRIVATE_PROVIDER_URLS,
      hostConcurrency: deps.env.HOST_INFERENCE_CONCURRENCY,
    };
    const result = await syncProviderModels(
      deps.db,
      provider,
      adapterForProvider(provider, runtime),
      { defaultContextWindow: deps.env.DEFAULT_CONTEXT_WINDOW, defaultMaxOutputTokens: deps.env.DEFAULT_MAX_OUTPUT_TOKENS },
      AbortSignal.timeout(20_000),
    );
    await deps.db.aiProvider.update({
      where: { id: provider.id },
      data: { healthStatus: 'HEALTHY', lastHealthCheckAt: new Date(), lastHealthError: null },
    });
    if (!provider.defaultModelId) {
      const preferred = await deps.db.aiModel.findFirst({ where: { providerId: provider.id, name: deps.env.DEFAULT_CHAT_MODEL } });
      if (preferred) await deps.db.aiProvider.update({ where: { id: provider.id }, data: { defaultModelId: preferred.id } });
    }
    log.info(result, 'bootstrap: synced Ollama models');
  } catch (err) {
    await deps.db.aiProvider.update({
      where: { id: provider.id },
      data: { healthStatus: 'DOWN', lastHealthCheckAt: new Date(), lastHealthError: (err as Error).message.slice(0, 500) },
    });
    log.warn({ err: (err as Error).message }, 'bootstrap: Ollama not reachable yet; models will sync when it is');
  }
}
