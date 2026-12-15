import { z } from 'zod';
import { parseKeyring, type Keyring } from '@xy/authentication';
import { createPrismaClient, type Database } from '@xy/database';
import { baseEnvSchema, loadEnv, type ProviderRuntimeOptions } from '@xy/platform';
import pino, { type Logger } from 'pino';

export const workerEnvSchema = baseEnvSchema.extend({
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  /** Seconds between provider health checks. */
  HEALTH_CHECK_INTERVAL_SEC: z.coerce.number().int().min(15).default(60),
  /** Translation jobs processed in parallel. Each still waits for scheduler slots per chunk. */
  TRANSLATION_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
});
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export interface WorkerContext {
  env: WorkerEnv;
  db: Database;
  keyring: Keyring;
  log: Logger;
  runtime: ProviderRuntimeOptions;
}

export function createContext(): WorkerContext {
  const env = loadEnv(workerEnvSchema);
  const keyring = parseKeyring(env.ENCRYPTION_KEYS);
  return {
    env,
    db: createPrismaClient({ url: env.DATABASE_URL, poolMax: Math.min(env.DATABASE_POOL_MAX, 5) }),
    keyring,
    log: pino({ level: env.LOG_LEVEL, base: { service: 'worker' } }),
    runtime: {
      keyring,
      allowPrivateProviderUrls: env.ALLOW_PRIVATE_PROVIDER_URLS,
      hostConcurrency: env.HOST_INFERENCE_CONCURRENCY,
    },
  };
}
