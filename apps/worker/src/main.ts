import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import {
  createQueue,
  createRedis,
  MAINTENANCE_JOBS,
  QUEUES,
  WORKER_HEARTBEAT_PREFIX,
  type OllamaPullJob,
} from '@xy/platform';
import { createContext } from './context';
import { runCleanup } from './jobs/cleanup';
import { runHealthChecks } from './jobs/health-check';
import { runOllamaPull } from './jobs/ollama-pull';

/**
 * Background worker. Phase 1 jobs: provider health checks and catalog sync, Ollama model
 * downloads, and housekeeping/retention. Document ingestion and embeddings (Phase 2) and
 * MT jobs (XY Translate) plug into the same process and the same inference scheduler.
 */
async function main() {
  const ctx = createContext();
  const { env, log } = ctx;
  const connection = createRedis(env.REDIS_URL, 'bullmq');
  const redis = createRedis(env.REDIS_URL, 'default');
  const workerId = `${os.hostname()}-${randomUUID().slice(0, 8)}`;

  const maintenanceQueue = createQueue(QUEUES.MAINTENANCE, connection);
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
      if (job.name === MAINTENANCE_JOBS.HEALTH_CHECK) return runHealthChecks(ctx);
      if (job.name === MAINTENANCE_JOBS.CLEANUP) {
        const res = await runCleanup(ctx);
        log.info(res, 'cleanup finished');
        return res;
      }
      log.warn({ name: job.name }, 'unknown maintenance job');
      return null;
    },
    { connection, concurrency: 1 },
  );

  // One download at a time: pulls are disk- and network-heavy on a small VPS.
  const ollama = new Worker<OllamaPullJob>(QUEUES.OLLAMA, (job) => runOllamaPull(ctx, job), { connection, concurrency: 1 });

  for (const w of [maintenance, ollama]) {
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
    await Promise.allSettled([maintenance.close(), ollama.close(), maintenanceQueue.close()]);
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
