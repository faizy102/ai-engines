import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

const readiness = z.object({ status: z.string(), database: z.boolean(), redis: z.boolean() });

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  const noLimit = { rateLimit: false } as const;

  app.get(
    '/health',
    { config: noLimit, schema: { tags: ['health'], summary: 'Liveness', response: { 200: z.object({ status: z.literal('ok') }) } } },
    async () => ({ status: 'ok' as const }),
  );

  app.get(
    '/health/ready',
    {
      config: noLimit,
      schema: {
        tags: ['health'],
        summary: 'Readiness (database and Redis)',
        response: { 200: readiness, 503: readiness },
      },
    },
    async (_request, reply) => {
      const [database, redis] = await Promise.all([
        app.deps.db.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
        app.deps.redis.ping().then((r) => r === 'PONG').catch(() => false),
      ]);
      const ok = database && redis;
      return reply.status(ok ? 200 : 503).send({ status: ok ? 'ready' : 'degraded', database, redis });
    },
  );
};
