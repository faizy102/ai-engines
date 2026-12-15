import { InferenceGateway, InferenceScheduler, ProviderHealthTracker } from '@xy/ai-core';
import { ModelRouter } from '@xy/platform';
import { createTranslationRuntime, runtimeOptionsFromEnv, type TranslationRuntime } from '@xy/translation';
import type { Redis } from 'ioredis';
import type { WorkerContext } from './context';

/**
 * The worker's translation runtime. It uses the same Redis scheduler as the API, so batch jobs
 * (PRIORITY.TRANSLATION) queue behind interactive and API requests for the shared CPU slots.
 */
export function createWorkerTranslation(ctx: WorkerContext, redis: Redis): TranslationRuntime {
  const { env, db, keyring } = ctx;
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
  return createTranslationRuntime({ db, scheduler, gateway, router, keyring, ...runtimeOptionsFromEnv(env) });
}
