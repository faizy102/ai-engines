import fs from 'node:fs/promises';
import os from 'node:os';
import { OllamaAdmin } from '@xy/ai-providers';
import { providerConfigFromRecord, WORKER_HEARTBEAT_PREFIX } from '@xy/platform';
import type { AlertDto, MonitoringOverviewDto } from '@xy/shared';
import type { AppDeps } from '../deps';

/** CPU utilization sampled over a short window (os.loadavg alone lags too much). */
async function cpuUtilization(sampleMs = 250): Promise<number> {
  const snap = () =>
    os.cpus().reduce(
      (acc, c) => {
        const total = Object.values(c.times).reduce((a, b) => a + b, 0);
        return { idle: acc.idle + c.times.idle, total: acc.total + total };
      },
      { idle: 0, total: 0 },
    );
  const a = snap();
  await new Promise((r) => setTimeout(r, sampleMs));
  const b = snap();
  const total = b.total - a.total;
  return total > 0 ? Math.round((1 - (b.idle - a.idle) / total) * 1000) / 10 : 0;
}

/** cgroup v2 memory limit/usage when running in a container. */
async function containerMemory(): Promise<{ limit: number | null; used: number | null }> {
  try {
    const [max, current] = await Promise.all([
      fs.readFile('/sys/fs/cgroup/memory.max', 'utf8'),
      fs.readFile('/sys/fs/cgroup/memory.current', 'utf8'),
    ]);
    const limit = max.trim() === 'max' ? null : Number(max.trim());
    return { limit, used: Number(current.trim()) };
  } catch {
    return { limit: null, used: null };
  }
}

async function disk(): Promise<{ total: number | null; used: number | null }> {
  try {
    const s = await fs.statfs('/');
    const total = s.blocks * s.bsize;
    return { total, used: total - s.bavail * s.bsize };
  } catch {
    return { total: null, used: null };
  }
}

export async function collectMonitoring(deps: AppDeps): Promise<MonitoringOverviewDto> {
  const { db, redis } = deps;
  const runtime = {
    keyring: deps.keyring,
    allowPrivateProviderUrls: deps.env.ALLOW_PRIVATE_PROVIDER_URLS,
    hostConcurrency: deps.env.HOST_INFERENCE_CONCURRENCY,
  };

  const ollamaProviders = await db.aiProvider.findMany({ where: { organizationId: null, type: 'OLLAMA', isEnabled: true } });
  const since = new Date(Date.now() - 15 * 60_000);

  const [cpuPct, container, diskInfo, pools, ollama, jobQueues, workers, recent, downProviders] = await Promise.all([
    cpuUtilization(),
    containerMemory(),
    disk(),
    deps.scheduler.stats(),
    Promise.all(
      ollamaProviders.map(async (p) => {
        const admin = new OllamaAdmin(providerConfigFromRecord(p, runtime));
        const start = Date.now();
        try {
          const [version, running] = await Promise.all([admin.version(), admin.running()]);
          return {
            providerId: p.id,
            name: p.name,
            reachable: true,
            version,
            latencyMs: Date.now() - start,
            running: running.map((r) => ({
              name: r.name,
              sizeBytes: r.size,
              sizeVramBytes: r.size_vram,
              contextLength: r.context_length ?? null,
              expiresAt: r.expires_at ?? null,
            })),
            error: null,
          };
        } catch (err) {
          return { providerId: p.id, name: p.name, reachable: false, version: null, latencyMs: null, running: [], error: (err as Error).message };
        }
      }),
    ),
    Promise.all(
      Object.entries(deps.queues).map(async ([, q]) => {
        const c = await q.getJobCounts('waiting', 'active', 'delayed', 'failed');
        return { queue: q.name, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0 };
      }),
    ),
    (async () => {
      const keys: string[] = [];
      let cursor = '0';
      do {
        const [next, batch] = await redis.scan(cursor, 'MATCH', `${WORKER_HEARTBEAT_PREFIX}*`, 'COUNT', 100);
        cursor = next;
        keys.push(...batch);
      } while (cursor !== '0' && keys.length < 100);
      const out = [];
      for (const key of keys) {
        const h = await redis.hgetall(key);
        if (!h.ts) continue;
        const ts = Number(h.ts);
        out.push({
          id: key.slice(WORKER_HEARTBEAT_PREFIX.length),
          hostname: h.hostname ?? 'unknown',
          lastHeartbeatAt: new Date(ts).toISOString(),
          online: Date.now() - ts < 30_000,
        });
      }
      return out;
    })(),
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT count(*) AS requests,
             count(*) FILTER (WHERE status = 'FAILED') AS failed,
             avg(queue_wait_ms) AS avg_queue,
             avg(ttft_ms) AS avg_ttft,
             avg(tokens_per_second) AS avg_tps
      FROM usage_records WHERE created_at >= ${since}`,
    db.aiProvider.findMany({ where: { isEnabled: true, healthStatus: 'DOWN', organizationId: null }, select: { name: true } }),
  ]);

  const r = recent[0] ?? {};
  const n = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
  const memTotal = os.totalmem();
  const memUsed = memTotal - os.freemem();
  const effectiveMemPct =
    container.limit && container.used ? (container.used / container.limit) * 100 : (memUsed / memTotal) * 100;

  const alerts: AlertDto[] = [];
  if (effectiveMemPct >= 92) alerts.push({ severity: 'critical', code: 'MEMORY_CRITICAL', message: `Memory at ${effectiveMemPct.toFixed(0)}%` });
  else if (effectiveMemPct >= 85) alerts.push({ severity: 'warning', code: 'MEMORY_HIGH', message: `Memory at ${effectiveMemPct.toFixed(0)}%` });
  if (diskInfo.total && diskInfo.used && diskInfo.used / diskInfo.total >= 0.9) {
    alerts.push({ severity: 'warning', code: 'DISK_HIGH', message: `Disk ${((diskInfo.used / diskInfo.total) * 100).toFixed(0)}% full` });
  }
  for (const o of ollama) {
    if (!o.reachable) alerts.push({ severity: 'critical', code: 'OLLAMA_UNREACHABLE', message: `${o.name} is unreachable: ${o.error}` });
  }
  for (const p of downProviders) alerts.push({ severity: 'warning', code: 'PROVIDER_DOWN', message: `${p.name} failed its last health check` });
  for (const p of pools) {
    if (p.waiting >= Math.max(5, p.limit * 3)) {
      alerts.push({ severity: 'warning', code: 'QUEUE_BACKLOG', message: `${p.waiting} requests waiting for pool "${p.pool}"` });
    }
  }
  const avgQueue = n(r.avg_queue);
  if (avgQueue !== null && avgQueue > 30_000) {
    alerts.push({ severity: 'warning', code: 'QUEUE_DELAY', message: `Average queue wait ${(avgQueue / 1000).toFixed(0)}s over 15 minutes` });
  }
  const reqs = Number(r.requests ?? 0);
  const failed = Number(r.failed ?? 0);
  if (failed >= 5 && failed / Math.max(reqs, 1) >= 0.2) {
    alerts.push({ severity: 'critical', code: 'INFERENCE_FAILURES', message: `${failed} of ${reqs} inference requests failed in 15 minutes` });
  }
  if (!workers.some((w) => w.online)) alerts.push({ severity: 'warning', code: 'NO_WORKER', message: 'No background worker is online' });

  const mem = process.memoryUsage();
  return {
    collectedAt: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      cpuCount: os.cpus().length,
      loadAverage: os.loadavg().map((v) => Math.round(v * 100) / 100),
      cpuUtilizationPct: cpuPct,
      memoryTotalBytes: memTotal,
      memoryUsedBytes: memUsed,
      memoryUtilizationPct: Math.round((memUsed / memTotal) * 1000) / 10,
      containerMemoryLimitBytes: container.limit,
      containerMemoryUsedBytes: container.used,
      diskTotalBytes: diskInfo.total,
      diskUsedBytes: diskInfo.used,
      uptimeSec: Math.round(os.uptime()),
    },
    process: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, uptimeSec: Math.round(process.uptime()) },
    ollama,
    inferencePools: pools,
    jobQueues,
    workers,
    recentInference: {
      windowMinutes: 15,
      requests: reqs,
      failed,
      avgQueueWaitMs: avgQueue,
      avgTtftMs: n(r.avg_ttft),
      avgTokensPerSecond: n(r.avg_tps),
    },
    alerts,
  };
}
