import { z } from 'zod';
import { isoDateTime } from './common';
import { ollamaRunningModelDto } from './providers';

export const alertDto = z.object({
  severity: z.enum(['warning', 'critical']),
  code: z.string(),
  message: z.string(),
});
export type AlertDto = z.infer<typeof alertDto>;

export const monitoringOverviewDto = z.object({
  collectedAt: isoDateTime,
  host: z.object({
    hostname: z.string(),
    platform: z.string(),
    cpuCount: z.number().int(),
    loadAverage: z.array(z.number()),
    cpuUtilizationPct: z.number(),
    memoryTotalBytes: z.number(),
    memoryUsedBytes: z.number(),
    memoryUtilizationPct: z.number(),
    /** cgroup limit when running in a container, else null. */
    containerMemoryLimitBytes: z.number().nullable(),
    containerMemoryUsedBytes: z.number().nullable(),
    diskTotalBytes: z.number().nullable(),
    diskUsedBytes: z.number().nullable(),
    uptimeSec: z.number(),
  }),
  process: z.object({
    rssBytes: z.number(),
    heapUsedBytes: z.number(),
    uptimeSec: z.number(),
  }),
  ollama: z.array(
    z.object({
      providerId: z.uuid(),
      name: z.string(),
      reachable: z.boolean(),
      version: z.string().nullable(),
      latencyMs: z.number().nullable(),
      running: z.array(ollamaRunningModelDto),
      error: z.string().nullable(),
    }),
  ),
  inferencePools: z.array(
    z.object({
      pool: z.string(),
      limit: z.number().int(),
      active: z.number().int(),
      waiting: z.number().int(),
    }),
  ),
  jobQueues: z.array(
    z.object({
      queue: z.string(),
      waiting: z.number().int(),
      active: z.number().int(),
      delayed: z.number().int(),
      failed: z.number().int(),
    }),
  ),
  workers: z.array(
    z.object({
      id: z.string(),
      hostname: z.string(),
      lastHeartbeatAt: isoDateTime,
      online: z.boolean(),
    }),
  ),
  recentInference: z.object({
    windowMinutes: z.number().int(),
    requests: z.number().int(),
    failed: z.number().int(),
    avgQueueWaitMs: z.number().nullable(),
    avgTtftMs: z.number().nullable(),
    avgTokensPerSecond: z.number().nullable(),
  }),
  alerts: z.array(alertDto),
});
export type MonitoringOverviewDto = z.infer<typeof monitoringOverviewDto>;

/** Lightweight status visible to every organization member (no host details). */
export const systemStatusDto = z.object({
  inferencePools: z.array(
    z.object({ pool: z.string(), limit: z.number().int(), active: z.number().int(), waiting: z.number().int() }),
  ),
  providers: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      healthStatus: z.string(),
      lastHealthCheckAt: isoDateTime.nullable(),
    }),
  ),
});
export type SystemStatusDto = z.infer<typeof systemStatusDto>;
