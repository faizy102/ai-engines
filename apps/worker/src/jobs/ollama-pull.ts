import type { Job } from 'bullmq';
import { OllamaAdmin } from '@xy/ai-providers';
import {
  adapterForProvider,
  providerConfigFromRecord,
  syncProviderModels,
  type OllamaPullJob,
  type OllamaPullProgressData,
} from '@xy/platform';
import type { WorkerContext } from '../context';

/** Downloads a model into the platform Ollama, reporting byte-level progress, then re-syncs the catalog. */
export async function runOllamaPull(ctx: WorkerContext, job: Job<OllamaPullJob>) {
  const { db, log } = ctx;
  const provider = await db.aiProvider.findFirst({ where: { id: job.data.providerId, organizationId: null, type: 'OLLAMA' } });
  if (!provider) throw new Error('Platform Ollama provider no longer exists');

  const admin = new OllamaAdmin(providerConfigFromRecord(provider, ctx.runtime));
  let lastReport = 0;
  let last: OllamaPullProgressData = { status: 'starting', completed: null, total: null };
  for await (const p of admin.pull(job.data.model)) {
    last = { status: p.status, completed: p.completed ?? last.completed, total: p.total ?? last.total };
    if (Date.now() - lastReport > 1_000) {
      lastReport = Date.now();
      await job.updateProgress(last);
    }
  }
  await job.updateProgress({ ...last, status: 'success' });

  const result = await syncProviderModels(
    db,
    provider,
    adapterForProvider(provider, ctx.runtime),
    { defaultContextWindow: ctx.env.DEFAULT_CONTEXT_WINDOW, defaultMaxOutputTokens: ctx.env.DEFAULT_MAX_OUTPUT_TOKENS },
    AbortSignal.timeout(60_000),
  );
  await db.auditLog.create({
    data: {
      actorType: job.data.requestedByUserId ? 'USER' : 'SYSTEM',
      actorUserId: job.data.requestedByUserId || null,
      action: 'ollama.pull_completed',
      targetType: 'ai_provider',
      targetId: provider.id,
      metadata: { model: job.data.model },
    },
  });
  log.info({ model: job.data.model, ...result }, 'ollama pull completed');
  return result;
}
