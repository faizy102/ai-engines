import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import {
  createQueue,
  createRedis,
  MAINTENANCE_JOBS,
  QUEUES,
  WORKER_HEARTBEAT_PREFIX,
  type MtInstallJob,
  type OllamaPullJob,
  type TranslationJobData,
  type TranslationWebhookData,
} from '@xy/platform';
import { syncMtModels } from '@xy/translation';
import { createContext } from './context';
import { runCleanup } from './jobs/cleanup';
import { runHealthChecks } from './jobs/health-check';
import { runOllamaPull } from './jobs/ollama-pull';
import { processMtInstall, processTranslationJob, processWebhook } from './jobs/translation';
import { runTranslationCleanup } from './jobs/translation-cleanup';
import { createWorkerTranslation } from './translation';

/**
 * Background worker. Jobs: provider health checks and catalog sync, Ollama model downloads,
 * housekeeping/retention, and XY Translate (batch translation jobs, signed job callbacks,
 * MT model installs). Translation shares the API's Redis inference scheduler.
 */
async function main() {
  const ctx = createContext();
  const { env, log } = ctx;
  const connection = createRedis(env.REDIS_URL, 'bullmq');
  const redis = createRedis(env.REDIS_URL, 'default');
  const workerId = `${os.hostname()}-${randomUUID().slice(0, 8)}`;

  const maintenanceQueue = createQueue(QUEUES.MAINTENANCE, connection);
  const translationQueue = createQueue<TranslationJobData>(QUEUES.TRANSLATION, connection);
  const webhookQueue = createQueue<TranslationWebhookData>(QUEUES.TRANSLATION_WEBHOOKS, connection);
  const translation = createWorkerTranslation(ctx, redis);
  await maintenanceQueue.upsertJobScheduler(
    MAINTENANCE_JOBS.HEALTH_CHECK,
    { every: env.HEALTH_CHECK_INTERVAL_SEC * 1000 },
    { name: MAINTENANCE_JOBS.HEALTH_CHECK, opts: { removeOnComplete: 50, removeOnFail: 100 } },
  );
  await maintenanceQueue.upsertJobScheduler(
    MAINTENANCE_JOBS.CLEANUP,
    { every: 60 * 60_000 },
    { name: MAINTENANCE_JOBS.CLEANUP, opts: { removeOnComplete: 50, removeOnFail: 100 } },
  );

  const maintenance = new Worker(
    QUEUES.MAINTENANCE,
    async (job) => {
      if (job.name === MAINTENANCE_JOBS.HEALTH_CHECK) {
        const health = await runHealthChecks(ctx);
        const mt = await syncMtModels(translation).catch((err: Error) => ({ error: err.message }));
        if ('added' in mt && (mt.added.length || mt.missing.length)) log.info(mt, 'MT models changed');
        return { ...health, mt };
      }
      if (job.name === MAINTENANCE_JOBS.CLEANUP) {
        const res = await runCleanup(ctx);
        const tr = await runTranslationCleanup(ctx, translationQueue);
        log.info({ ...res, ...tr }, 'cleanup finished');
        return { ...res, ...tr };
      }
      log.warn({ name: job.name }, 'unknown maintenance job');
      return null;
    },
    { connection, concurrency: 1 },
  );

  // One download at a time: pulls are disk- and network-heavy on a small VPS.
  const ollama = new Worker<OllamaPullJob>(QUEUES.OLLAMA, (job) => runOllamaPull(ctx, job), { connection, concurrency: 1 });

  // Translation jobs: units are claimed chunk by chunk; MT/LLM calls take scheduler slots at
  // PRIORITY.TRANSLATION, so interactive and API requests go first on the shared CPU.
  const translationWorker = new Worker<TranslationJobData>(QUEUES.TRANSLATION, (job) => processTranslationJob(ctx, translation, webhookQueue, job), {
    connection,
    concurrency: env.TRANSLATION_WORKER_CONCURRENCY,
    lockDuration: 120_000,
  });
  const webhooks = new Worker<TranslationWebhookData>(QUEUES.TRANSLATION_WEBHOOKS, (job) => processWebhook(translation, job), { connection, concurrency: 4 });
  // One model install at a time (download + conversion are disk- and CPU-heavy).
  const translateAdmin = new Worker<MtInstallJob>(QUEUES.TRANSLATE_ADMIN, (job) => processMtInstall(ctx, translation, job), {
    connection,
    concurrency: 1,
    lockDuration: 300_000,
  });

  const workers = [maintenance, ollama, translationWorker, webhooks, translateAdmin];
  for (const w of workers) {
    w.on('failed', (job, err) => log.error({ queue: w.name, job: job?.name, err: err.message }, 'job failed'));
    w.on('error', (err) => log.error({ queue: w.name, err: err.message }, 'worker error'));
  }

  const heartbeatKey = WORKER_HEARTBEAT_PREFIX + workerId;
  const beat = () =>
    redis
      .multi()
      .hset(heartbeatKey, { hostname: os.hostname(), pid: String(process.pid), ts: String(Date.now()) })
      .expire(heartbeatKey, 60)
      .exec()
      .catch((err) => log.warn({ err: (err as Error).message }, 'heartbeat failed'));
  await beat();
  const heartbeat = setInterval(beat, 10_000);

  // Run a health check right away so a fresh deployment does not wait a full interval.
  await maintenanceQueue.add(MAINTENANCE_JOBS.HEALTH_CHECK, {}, { removeOnComplete: 50 });
  log.info({ workerId }, 'worker started');

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'worker shutting down');
    clearInterval(heartbeat);
    const force = setTimeout(() => process.exit(1), 30_000);
    force.unref();
    await Promise.allSettled([...workers.map((w) => w.close()), maintenanceQueue.close(), translationQueue.close(), webhookQueue.close()]);
    await redis.del(heartbeatKey).catch(() => undefined);
    redis.disconnect();
    connection.disconnect();
    await ctx.db.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
