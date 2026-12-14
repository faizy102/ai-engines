import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { Prisma } from '@xy/database';
import {
  paginated,
  usageQuery,
  usageRecordDto,
  usageRecordsQuery,
  usageResponse,
  type ProviderType,
  type UsageSeriesPointDto,
} from '@xy/shared';
import { toUsageRecordDto } from '../lib/dto';
import { badRequest } from '../lib/errors';
import { decodeCursor, pageOf } from '../lib/pagination';
import { requireTenant } from '../plugins/auth';

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);

const MAX_RANGE_DAYS = 400;

export const usageRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.deps;
  const tags = ['usage'];

  app.get(
    '/usage',
    { schema: { tags, summary: 'Usage summary, time series and per-model breakdown', querystring: usageQuery, response: { 200: usageResponse } } },
    async (request) => {
      const t = await requireTenant(request, 'usage:read');
      const interval = request.query.interval;
      const to = request.query.to ? new Date(request.query.to) : new Date();
      const from = request.query.from ? new Date(request.query.from) : new Date(to.getTime() - 7 * 86_400_000);
      if (from >= to) throw badRequest('"from" must be before "to"');
      if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) throw badRequest(`Range is limited to ${MAX_RANGE_DAYS} days`);
      if (interval === 'hour' && to.getTime() - from.getTime() > 14 * 86_400_000) throw badRequest('Hourly series are limited to 14 days');
      const where = Prisma.sql`organization_id = ${t.organizationId}::uuid AND created_at >= ${from} AND created_at < ${to}`;

      const [summaryRows, seriesRows, modelRows] = await Promise.all([
        db.$queryRaw<Array<Record<string, unknown>>>`
          SELECT count(*) AS requests,
                 count(*) FILTER (WHERE status = 'SUCCEEDED') AS succeeded,
                 count(*) FILTER (WHERE status = 'FAILED') AS failed,
                 count(*) FILTER (WHERE status = 'CANCELLED') AS cancelled,
                 coalesce(sum(input_tokens), 0) AS input_tokens,
                 coalesce(sum(output_tokens), 0) AS output_tokens,
                 avg(duration_ms) FILTER (WHERE status = 'SUCCEEDED') AS avg_duration,
                 avg(ttft_ms) AS avg_ttft,
                 avg(tokens_per_second) AS avg_tps,
                 avg(queue_wait_ms) AS avg_queue,
                 coalesce(sum(estimated_cost_usd), 0) AS cost,
                 count(DISTINCT user_id) AS active_users
          FROM usage_records WHERE ${where}`,
        db.$queryRaw<Array<Record<string, unknown>>>`
          SELECT date_trunc(${interval}, created_at, 'UTC') AS bucket,
                 count(*) AS requests,
                 count(*) FILTER (WHERE status = 'FAILED') AS failed,
                 coalesce(sum(input_tokens), 0) AS input_tokens,
                 coalesce(sum(output_tokens), 0) AS output_tokens,
                 avg(duration_ms) FILTER (WHERE status = 'SUCCEEDED') AS avg_duration,
                 avg(ttft_ms) AS avg_ttft
          FROM usage_records WHERE ${where}
          GROUP BY 1 ORDER BY 1`,
        db.$queryRaw<Array<Record<string, unknown>>>`
          SELECT model_name, provider_type::text AS provider_type,
                 count(*) AS requests,
                 coalesce(sum(input_tokens), 0) AS input_tokens,
                 coalesce(sum(output_tokens), 0) AS output_tokens,
                 avg(tokens_per_second) AS avg_tps,
                 coalesce(sum(estimated_cost_usd), 0) AS cost
          FROM usage_records WHERE ${where}
          GROUP BY 1, 2 ORDER BY requests DESC LIMIT 50`,
      ]);

      const s = summaryRows[0] ?? {};
      const requests = num(s.requests);
      const succeeded = num(s.succeeded);

      // Fill empty buckets so charts have a continuous axis.
      const step = interval === 'hour' ? 3_600_000 : 86_400_000;
      const byBucket = new Map(seriesRows.map((r) => [new Date(r.bucket as Date).getTime(), r]));
      const series: UsageSeriesPointDto[] = [];
      const start = new Date(from);
      if (interval === 'day') start.setUTCHours(0, 0, 0, 0);
      else start.setUTCMinutes(0, 0, 0);
      for (let ts = start.getTime(); ts < to.getTime(); ts += step) {
        const r = byBucket.get(ts);
        series.push({
          bucket: new Date(ts).toISOString(),
          requests: num(r?.requests),
          failed: num(r?.failed),
          inputTokens: num(r?.input_tokens),
          outputTokens: num(r?.output_tokens),
          avgDurationMs: numOrNull(r?.avg_duration),
          avgTtftMs: numOrNull(r?.avg_ttft),
        });
      }

      return {
        from: from.toISOString(),
        to: to.toISOString(),
        interval,
        summary: {
          requests,
          succeeded,
          failed: num(s.failed),
          cancelled: num(s.cancelled),
          successRate: requests > 0 ? Math.round((succeeded / requests) * 10_000) / 10_000 : null,
          inputTokens: num(s.input_tokens),
          outputTokens: num(s.output_tokens),
          avgDurationMs: numOrNull(s.avg_duration),
          avgTtftMs: numOrNull(s.avg_ttft),
          avgTokensPerSecond: numOrNull(s.avg_tps),
          avgQueueWaitMs: numOrNull(s.avg_queue),
          estimatedCostUsd: Math.round(num(s.cost) * 1e6) / 1e6,
          activeUsers: num(s.active_users),
        },
        series,
        byModel: modelRows.map((r) => ({
          modelName: String(r.model_name),
          providerType: (r.provider_type as ProviderType | null) ?? null,
          requests: num(r.requests),
          inputTokens: num(r.input_tokens),
          outputTokens: num(r.output_tokens),
          avgTokensPerSecond: numOrNull(r.avg_tps),
          estimatedCostUsd: Math.round(num(r.cost) * 1e6) / 1e6,
        })),
      };
    },
  );

  app.get(
    '/usage/records',
    { schema: { tags, summary: 'Request log', querystring: usageRecordsQuery, response: { 200: paginated(usageRecordDto) } } },
    async (request) => {
      const t = await requireTenant(request, 'usage:read');
      const cursor = decodeCursor<{ id: string }>(request.query.cursor);
      const rows = await db.usageRecord.findMany({
        where: {
          organizationId: t.organizationId,
          ...(request.query.status ? { status: request.query.status } : {}),
          ...(cursor ? { id: { lt: cursor.id } } : {}),
        },
        include: { user: true, apiKey: true },
        orderBy: { id: 'desc' },
        take: request.query.limit + 1,
      });
      const page = pageOf(rows, request.query.limit, (r) => ({ id: r.id }));
      return { data: page.data.map(toUsageRecordDto), nextCursor: page.nextCursor };
    },
  );
};
