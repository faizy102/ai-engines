import { randomUUID } from 'node:crypto';
import type { Job, Queue } from 'bullmq';
import type { MtInstallJob, TranslationJobData, TranslationWebhookData } from '@xy/platform';
import { deliverJobWebhook, runTranslationJob, syncMtModels, type TranslationRuntime } from '@xy/translation';
import type { WorkerContext } from '../context';

const isFinalAttempt = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

export function enqueueWebhook(queue: Queue<TranslationWebhookData>, jobId: string) {
  return queue.add(
    'deliver',
    { jobId, deliveryId: randomUUID() },
    { jobId: `wh-${jobId}-${Date.now()}`, attempts: 8, backoff: { type: 'exponential', delay: 15_000 } },
  );
}

/** Runs one translation job; throws to let BullMQ retry when segments wait for an engine. */
export async function processTranslationJob(
  ctx: WorkerContext,
  rt: TranslationRuntime,
  webhooks: Queue<TranslationWebhookData>,
  job: Job<TranslationJobData>,
) {
  const result = await runTranslationJob(rt, job.data.jobId, {
    defaultChatAlias: ctx.env.DEFAULT_CHAT_MODEL,
    finalAttempt: isFinalAttempt(job),
    log: ctx.log,
  });
  ctx.log.info({ jobId: job.data.jobId, status: result.status, attempt: job.attemptsMade + 1 }, 'translation job run finished');
  if (result.status === 'RETRY') throw new Error('Some segments are waiting for an unavailable engine; the job will be retried');
  if (result.notify) await enqueueWebhook(webhooks, job.data.jobId);
  return result;
}

export async function processWebhook(rt: TranslationRuntime, job: Job<TranslationWebhookData>) {
  return deliverJobWebhook(rt, job.data.jobId, job.data.deliveryId, isFinalAttempt(job));
}

const INSTALL_TIMEOUT_MS = 2 * 60 * 60_000;

/** Asks the translation service to install a model, follows its progress, then syncs mt_models. */
export async function processMtInstall(ctx: WorkerContext, rt: TranslationRuntime, job: Job<MtInstallJob>) {
  const { db, log } = ctx;
  const mt = rt.mt;
  const modelId = job.data.repo.split('/')[1]!.toLowerCase();
  const fail = async (message: string) => {
    await db.mtModel.updateMany({ where: { id: modelId, status: 'INSTALLING' }, data: { status: 'FAILED', error: message.slice(0, 1000) } });
    throw new Error(message);
  };
  if (!mt) return fail('The translation service is not configured (TRANSLATE_BASE_URL)');
  try {
    await mt.install(job.data.repo, job.data.revision ?? undefined, job.data.force ?? false);
  } catch (err) {
    // 409: an install of this model is already running in the service; follow it.
    if ((err as { code?: string }).code !== 'CONFLICT') return fail((err as Error).message);
  }
  const deadline = Date.now() + INSTALL_TIMEOUT_MS;
  let lastProgress = '';
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    let m;
    try {
      m = await mt.model(modelId);
    } catch (err) {
      if (Date.now() > deadline) return fail(`Install did not finish: ${(err as Error).message}`);
      continue;
    }
    const progress = { phase: m.progress?.phase ?? m.status, completed: m.progress?.completed ?? null, total: m.progress?.total ?? null };
    const key = JSON.stringify(progress);
    if (key !== lastProgress) {
      lastProgress = key;
      await job.updateProgress(progress);
    }
    if (m.status === 'installed') break;
    if (m.status === 'failed') return fail(m.error ?? 'Installation failed');
    if (Date.now() > deadline) return fail('Installation timed out');
  }
  const sync = await syncMtModels(rt);
  await db.auditLog.create({
    data: {
      actorType: job.data.requestedByUserId ? 'USER' : 'SYSTEM',
      actorUserId: job.data.requestedByUserId || null,
      action: 'translation.model_installed',
      targetType: 'mt_model',
      targetId: modelId,
      metadata: { repo: job.data.repo, revision: job.data.revision ?? null },
    },
  });
  log.info({ modelId, sync }, 'MT model installed');
  return { modelId };
}
