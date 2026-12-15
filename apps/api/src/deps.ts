import { InferenceGateway, InferenceScheduler, ProviderHealthTracker } from '@xy/ai-core';
import { parseKeyring, type Keyring } from '@xy/authentication';
import { createPrismaClient, type Database } from '@xy/database';
import {
  createQueue,
  createRedis,
  ModelRouter,
  QUEUES,
  type MtInstallJob,
  type OllamaPullJob,
  type TranslationJobData,
  type TranslationWebhookData,
} from '@xy/platform';
import { createTranslationRuntime, runtimeOptionsFromEnv, type TranslationRuntime } from '@xy/translation';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ApiEnv } from './config/env';
import { CancellationRegistry } from './services/cancellation';

/** Everything a request handler may need, created once per process (and per test suite). */
export interface AppDeps {
  env: ApiEnv;
  db: Database;
  redis: Redis;
  keyring: Keyring;
  scheduler: InferenceScheduler;
  health: ProviderHealthTracker;
  gateway: InferenceGateway;
  router: ModelRouter;
  queues: {
    ollama: Queue<OllamaPullJob>;
    maintenance: Queue;
    translation: Queue<TranslationJobData>;
    translationWebhooks: Queue<TranslationWebhookData>;
    translateAdmin: Queue<MtInstallJob>;
  };
  translation: TranslationRuntime;
  cancellations: CancellationRegistry;
  close(): Promise<void>;
}

export function createDeps(env: ApiEnv): AppDeps {
  const db = createPrismaClient({ url: env.DATABASE_URL, poolMax: env.DATABASE_POOL_MAX });
  const redis = createRedis(env.REDIS_URL, 'default');
  const subscriber = createRedis(env.REDIS_URL, 'subscriber');
  const bullConnection = createRedis(env.REDIS_URL, 'bullmq');
  const keyring = parseKeyring(env.ENCRYPTION_KEYS);
  const scheduler = new InferenceScheduler(redis);
  const health = new ProviderHealthTracker(redis);
  const gateway = new InferenceGateway(scheduler, health, {
    maxQueueSize: env.INFERENCE_QUEUE_MAX_SIZE,
    maxQueueWaitMs: env.INFERENCE_QUEUE_MAX_WAIT_MS,
  });
  const router = new ModelRouter(db, {
    keyring,
    allowPrivateProviderUrls: env.ALLOW_PRIVATE_PROVIDER_URLS,
    hostConcurrency: env.HOST_INFERENCE_CONCURRENCY,
    defaultChatAlias: env.DEFAULT_CHAT_MODEL,
    defaultEmbeddingAlias: env.DEFAULT_EMBEDDING_MODEL,
    defaultKeepAlive: env.OLLAMA_KEEP_ALIVE,
  });
  const queues = {
    ollama: createQueue<OllamaPullJob>(QUEUES.OLLAMA, bullConnection),
    maintenance: createQueue(QUEUES.MAINTENANCE, bullConnection),
    translation: createQueue<TranslationJobData>(QUEUES.TRANSLATION, bullConnection),
    translationWebhooks: createQueue<TranslationWebhookData>(QUEUES.TRANSLATION_WEBHOOKS, bullConnection),
    translateAdmin: createQueue<MtInstallJob>(QUEUES.TRANSLATE_ADMIN, bullConnection),
  };
  const translation = createTranslationRuntime({ db, scheduler, gateway, router, keyring, ...runtimeOptionsFromEnv(env) });
  const cancellations = new CancellationRegistry(redis, subscriber);

  return {
    env,
    db,
    redis,
    keyring,
    scheduler,
    health,
    gateway,
    router,
    queues,
    translation,
    cancellations,
    async close() {
      await Promise.allSettled(Object.values(queues).map((q) => q.close()));
      await cancellations.close();
      await db.$disconnect();
      redis.disconnect();
      bullConnection.disconnect();
    },
  };
}
