import type { Queue } from 'bullmq';
import type { TranslationJobData } from '@xy/platform';
import type { WorkerContext } from '../context';

const STALE_JOB_MS = 15 * 60_000;
const DEFAULT_CACHE_TTL_DAYS = 30;
const DEFAULT_JOB_RETENTION_DAYS = 30;

/**
 * Translation housekeeping:
 *  - cache entries past their organization's TTL are deleted;
 *  - finished jobs past the retention period lose their segment text and results (the job row
 *    and its counters stay for statistics);
 *  - QUEUED/RUNNING jobs with no progress for 15 minutes are queued again (lost BullMQ job,
 *    crashed worker); the runner resumes from the pending units.
 */
export async function runTranslationCleanup(ctx: WorkerContext, translationQueue: Queue<TranslationJobData>) {
  const { db } = ctx;
  const now = Date.now();
  const settings = await db.translationSettings.findMany({ select: { organizationId: true, cacheTtlDays: true, jobRetentionDays: true } });

  let cacheDeleted = 0;
  for (const s of settings) {
    const res = await db.translationCacheEntry.deleteMany({ where: { organizationId: s.organizationId, createdAt: { lt: new Date(now - s.cacheTtlDays * 86_400_000) } } });
    cacheDeleted += res.count;
  }
  const res = await db.translationCacheEntry.deleteMany({
    where: { organizationId: { notIn: settings.map((s) => s.organizationId) }, createdAt: { lt: new Date(now - DEFAULT_CACHE_TTL_DAYS * 86_400_000) } },
  });
  cacheDeleted += res.count;

  const retention = new Map(settings.map((s) => [s.organizationId, s.jobRetentionDays]));
  const oldest = new Date(now - Math.min(DEFAULT_JOB_RETENTION_DAYS, ...settings.map((s) => s.jobRetentionDays)) * 86_400_000);
  const candidates = await db.translationJob.findMany({
    where: { purgedAt: null, finishedAt: { lt: oldest }, status: { in: ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'] } },
    select: { id: true, organizationId: true, finishedAt: true },
    take: 500,
  });
  let jobsPurged = 0;
  for (const j of candidates) {
    const days = retention.get(j.organizationId) ?? DEFAULT_JOB_RETENTION_DAYS;
    if (j.finishedAt!.getTime() >= now - days * 86_400_000) continue;
    await db.$transaction([
      db.translationJobSegment.deleteMany({ where: { jobId: j.id } }),
      db.translationJob.update({ where: { id: j.id }, data: { purgedAt: new Date(), encryptedCallbackSecret: null } }),
    ]);
    jobsPurged++;
  }

  const stale = await db.translationJob.findMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] }, updatedAt: { lt: new Date(now - STALE_JOB_MS) } },
    select: { id: true },
    take: 100,
  });
  let requeued = 0;
  if (stale.length > 0) {
    const queued = await translationQueue.getJobs(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'], 0, 2000);
    const live = new Set(queued.map((q) => q.data.jobId));
    for (const j of stale) {
      if (live.has(j.id)) continue;
      await db.translationJob.update({ where: { id: j.id }, data: { updatedAt: new Date() } });
      await translationQueue.add('translate', { jobId: j.id }, { jobId: `${j.id}-rec${now}`, attempts: 4, backoff: { type: 'exponential', delay: 30_000 } });
      requeued++;
    }
  }

  return { cacheDeleted, jobsPurged, staleJobsRequeued: requeued };
}
