import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { visibleTo } from '@xy/platform';
import { monitoringOverviewDto, systemStatusDto } from '@xy/shared';
import { requireSuperAdmin, requireTenant } from '../plugins/auth';
import { collectMonitoring } from '../services/monitoring';

export const monitoringRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app;

  app.get(
    '/system/status',
    { schema: { tags: ['monitoring'], summary: 'Inference queue and provider health (any member)', response: { 200: systemStatusDto } } },
    async (request) => {
      const t = await requireTenant(request, 'org:read');
      const [pools, providers] = await Promise.all([
        deps.scheduler.stats(),
        deps.db.aiProvider.findMany({
          where: { ...visibleTo(t.organizationId), isEnabled: true },
          select: { id: true, name: true, healthStatus: true, lastHealthCheckAt: true },
          orderBy: { createdAt: 'asc' },
        }),
      ]);
      return {
        inferencePools: pools,
        providers: providers.map((p) => ({
          id: p.id,
          name: p.name,
          healthStatus: p.healthStatus,
          lastHealthCheckAt: p.lastHealthCheckAt?.toISOString() ?? null,
        })),
      };
    },
  );

  app.get(
    '/admin/monitoring',
    { schema: { tags: ['monitoring'], summary: 'Server, Ollama, queue and worker monitoring (super admin)', response: { 200: monitoringOverviewDto } } },
    async (request) => {
      await requireSuperAdmin(request);
      return collectMonitoring(deps);
    },
  );
};
