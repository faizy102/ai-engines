import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

/** Background job queues. Payloads are small references; workers load state from Postgres. */
export const QUEUES = {
  /** Super-admin Ollama operations that can take minutes (model downloads). */
  OLLAMA: 'ollama-admin',
  /** Periodic platform upkeep: health checks, cleanup, retention. */
  MAINTENANCE: 'maintenance',
  /** XY Translate batch jobs (one BullMQ job per translation job; units live in Postgres). */
  TRANSLATION: 'translation',
  /** Signed job-finished callbacks, retried with backoff. */
  TRANSLATION_WEBHOOKS: 'translation-webhooks',
  /** Super-admin MT model installs in the translation service. */
  TRANSLATE_ADMIN: 'translate-admin',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface OllamaPullJob {
  providerId: string;
  model: string;
  requestedByUserId: string;
}

export interface OllamaPullProgressData {
  status: string;
  completed: number | null;
  total: number | null;
}

export interface TranslationJobData {
  jobId: string;
}

export interface TranslationWebhookData {
  jobId: string;
  /** Stable per finished state, sent as XY-Delivery. */
  deliveryId: string;
}

export interface MtInstallJob {
  repo: string;
  revision?: string | null;
  force?: boolean;
  requestedByUserId: string;
}

export const MAINTENANCE_JOBS = {
  HEALTH_CHECK: 'provider-health-check',
  CLEANUP: 'cleanup',
} as const;

export function createQueue<T>(name: QueueName, connection: Redis): Queue<T> {
  return new Queue<T>(name, {
    connection,
    defaultJobOptions: {
      removeOnComplete: { age: 7 * 24 * 3600, count: 200 },
      removeOnFail: { age: 14 * 24 * 3600, count: 500 },
    },
  });
}

export const WORKER_HEARTBEAT_PREFIX = 'xy:workers:';
