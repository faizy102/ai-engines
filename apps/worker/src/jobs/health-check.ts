import { adapterForProvider, syncProviderModels } from '@xy/platform';
import type { WorkerContext } from '../context';

const ORG_PROVIDER_INTERVAL_MS = 5 * 60_000;

/**
 * Persists provider health so the dashboard, router and monitoring agree on what is up.
 * Platform providers are checked every run; tenant providers at most every five minutes.
 * Platform Ollama catalogs are re-synced on every healthy check, so models pulled with the
 * CLI (or removed) show up without manual action.
 */
export async function runHealthChecks(ctx: WorkerContext): Promise<{ checked: number; down: number }> {
  const { db, log } = ctx;
  const providers = await db.aiProvider.findMany({ where: { isEnabled: true } });
  let checked = 0;
  let down = 0;
  for (const p of providers) {
    if (p.organizationId && p.lastHealthCheckAt && Date.now() - p.lastHealthCheckAt.getTime() < ORG_PROVIDER_INTERVAL_MS) continue;
    checked++;
    const adapter = adapterForProvider(p, ctx.runtime);
    try {
      await adapter.testConnection(AbortSignal.timeout(10_000));
      await db.aiProvider.update({
        where: { id: p.id },
        data: { healthStatus: 'HEALTHY', lastHealthCheckAt: new Date(), lastHealthError: null },
      });
      if (p.organizationId === null && p.type === 'OLLAMA') {
        const res = await syncProviderModels(
          db,
          p,
          adapter,
          { defaultContextWindow: ctx.env.DEFAULT_CONTEXT_WINDOW, defaultMaxOutputTokens: ctx.env.DEFAULT_MAX_OUTPUT_TOKENS },
          AbortSignal.timeout(30_000),
        );
        if (res.added || res.markedMissing) log.info({ provider: p.name, ...res }, 'ollama catalog changed');
        if (!p.defaultModelId) {
          const preferred = await db.aiModel.findFirst({ where: { providerId: p.id, name: ctx.env.DEFAULT_CHAT_MODEL } });
          if (preferred) await db.aiProvider.update({ where: { id: p.id }, data: { defaultModelId: preferred.id } });
        }
      }
    } catch (err) {
      down++;
      const message = (err as Error).message.slice(0, 500);
      if (p.healthStatus !== 'DOWN') log.warn({ provider: p.name, err: message }, 'provider is down');
      await db.aiProvider.update({
        where: { id: p.id },
        data: { healthStatus: 'DOWN', lastHealthCheckAt: new Date(), lastHealthError: message },
      });
    }
  }
  return { checked, down };
}
