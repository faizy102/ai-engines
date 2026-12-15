import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { AppDeps } from './deps';
import { apiKeyRoutes } from './modules/api-keys';
import { authRoutes } from './modules/auth';
import { conversationRoutes } from './modules/conversations';
import { healthRoutes } from './modules/health';
import { monitoringRoutes } from './modules/monitoring';
import { openAiRoutes } from './modules/openai';
import { organizationRoutes } from './modules/organizations';
import { providerRoutes } from './modules/providers';
import { translateRoutes } from './modules/translate';
import { translationAdminRoutes } from './modules/translation-admin';
import { translationResourceRoutes } from './modules/translation-resources';
import { usageRoutes } from './modules/usage';
import { authPlugin } from './plugins/auth';
import { registerErrorHandling } from './plugins/errors';

export interface BuildOptions {
  logger?: boolean | object;
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

export async function buildApp(deps: AppDeps, options: BuildOptions = {}): Promise<FastifyInstance> {
  const { env } = deps;
  const app = Fastify({
    logger:
      options.logger ??
      (env.NODE_ENV === 'development'
        ? { level: env.LOG_LEVEL, transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } } }
        : { level: env.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie'] }),
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 2 * 1024 * 1024,
    requestIdHeader: 'x-request-id',
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('deps', deps);

  // Set early so it is present on hijacked (streaming) responses too.
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || env.CORS_ORIGINS.includes(origin.replace(/\/$/, ''))),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'x-organization-id', 'x-requested-with', 'idempotency-key', 'x-request-id'],
    exposedHeaders: ['x-request-id', 'retry-after'],
    maxAge: 600,
  });
  await app.register(cookie);
  await app.register(authPlugin);
  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_API_PER_MINUTE,
    timeWindow: '1 minute',
    redis: deps.redis,
    nameSpace: 'xy:rl:',
    // After authentication, so limits apply per API key / user rather than per shared IP.
    hook: 'preHandler',
    keyGenerator: (req) =>
      req.auth?.kind === 'apiKey' ? `k:${req.auth.apiKeyId}` : req.auth?.kind === 'user' ? `u:${req.auth.userId}` : `ip:${req.ip}`,
    errorResponseBuilder: (_req, ctx) => ({ statusCode: ctx.statusCode, message: `Rate limit exceeded, retry in ${ctx.after}` }),
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'XY AI API',
        version: '1.0.0',
        description:
          'Multi-tenant AI platform API. Dashboard sessions use a JWT plus the X-Organization-Id header; ' +
          'external applications use organization API keys (Bearer xyai_sk_...). See docs/API.md for conventions.',
      },
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer', description: 'Access token (JWT) or API key (xyai_sk_...)' },
        },
      },
      security: [{ bearer: [] }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs', uiConfig: { docExpansion: 'list', deepLinking: true } });

  registerErrorHandling(app);

  await app.register(healthRoutes);
  await app.register(
    async (v1) => {
      await v1.register(authRoutes, { prefix: '/auth' });
      await v1.register(organizationRoutes);
      await v1.register(providerRoutes);
      await v1.register(conversationRoutes);
      await v1.register(apiKeyRoutes);
      await v1.register(usageRoutes);
      await v1.register(monitoringRoutes);
      await v1.register(openAiRoutes);
      await v1.register(translateRoutes);
      await v1.register(translationAdminRoutes);
      await v1.register(translationResourceRoutes);
    },
    { prefix: '/v1' },
  );

  return app;
}
