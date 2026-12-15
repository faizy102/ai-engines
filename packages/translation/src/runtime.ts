import type { InferenceGateway, InferenceScheduler, PoolSpec } from '@xy/ai-core';
import type { Keyring } from '@xy/authentication';
import type { Database, TranslationSettings } from '@xy/database';
import type { ModelRouter } from '@xy/platform';
import type { EngineChoice, Formality } from '@xy/shared';
import { DEFAULT_LLM_LANGUAGES } from './languages';
import { MtServiceClient } from './mt-client';

export interface TranslationLimits {
  /** Lines sent to the MT service per call (each call holds one scheduler slot). */
  chunkSize: number;
  /** Segments per LLM request, and a character budget per request. */
  llmBatchSize: number;
  llmBatchChars: number;
  maxQueueSize: number;
  maxQueueWaitMs: number;
}

/** Everything translation code needs, built once per process by the API and the worker. */
export interface TranslationRuntime {
  db: Database;
  scheduler: InferenceScheduler;
  gateway: InferenceGateway;
  router: ModelRouter;
  keyring: Keyring;
  /** Null when TRANSLATE_BASE_URL is not configured (MT engines are then unavailable). */
  mt: MtServiceClient | null;
  /** Pool MT calls take a slot from: the shared `host` pool by default. */
  mtPool: PoolSpec;
  limits: TranslationLimits;
  allowNonCommercialModels: boolean;
  allowPrivateWebhooks: boolean;
}

export interface TranslationRuntimeOptions extends Omit<TranslationRuntime, 'mt'> {
  mtBaseUrl?: string | null;
  mtToken?: string | null;
}

export function createTranslationRuntime(options: TranslationRuntimeOptions): TranslationRuntime {
  const { mtBaseUrl, mtToken, ...rest } = options;
  return { ...rest, mt: mtBaseUrl ? new MtServiceClient({ baseUrl: mtBaseUrl, token: mtToken }) : null };
}

/** Environment keys shared by the API and the worker (validated in @xy/platform's env schema). */
export interface TranslationEnv {
  TRANSLATE_BASE_URL?: string;
  TRANSLATE_API_TOKEN?: string;
  MT_USES_HOST_POOL: boolean;
  MT_CONCURRENCY: number;
  HOST_INFERENCE_CONCURRENCY: number;
  TRANSLATE_CHUNK_SIZE: number;
  TRANSLATE_LLM_BATCH_SIZE: number;
  INFERENCE_QUEUE_MAX_SIZE: number;
  INFERENCE_QUEUE_MAX_WAIT_MS: number;
  ALLOW_NON_COMMERCIAL_MT_MODELS: boolean;
  ALLOW_PRIVATE_WEBHOOK_URLS: boolean;
}

export function runtimeOptionsFromEnv(env: TranslationEnv) {
  return {
    mtBaseUrl: env.TRANSLATE_BASE_URL ?? null,
    mtToken: env.TRANSLATE_API_TOKEN ?? null,
    mtPool: env.MT_USES_HOST_POOL ? { key: 'host', limit: env.HOST_INFERENCE_CONCURRENCY } : { key: 'mt', limit: env.MT_CONCURRENCY },
    limits: {
      chunkSize: env.TRANSLATE_CHUNK_SIZE,
      llmBatchSize: env.TRANSLATE_LLM_BATCH_SIZE,
      llmBatchChars: 3000,
      maxQueueSize: env.INFERENCE_QUEUE_MAX_SIZE,
      maxQueueWaitMs: env.INFERENCE_QUEUE_MAX_WAIT_MS,
    },
    allowNonCommercialModels: env.ALLOW_NON_COMMERCIAL_MT_MODELS,
    allowPrivateWebhooks: env.ALLOW_PRIVATE_WEBHOOK_URLS,
  };
}

// ---------------------------------------------------------------- settings

export interface EffectiveSettings {
  defaultEngine: EngineChoice;
  defaultLlmModelId: string | null;
  formality: Formality;
  styleGuide: string | null;
  instructions: string | null;
  cacheEnabled: boolean;
  cacheTtlDays: number;
  jobRetentionDays: number;
  webhookUrl: string | null;
  encryptedWebhookSecret: string | null;
  webhookSecretHint: string | null;
}

export function effectiveSettings(row: TranslationSettings | null): EffectiveSettings {
  return {
    defaultEngine: (row?.defaultEngine as EngineChoice | undefined) ?? 'auto',
    defaultLlmModelId: row?.defaultLlmModelId ?? null,
    formality: (row?.formality as Formality | undefined) ?? 'default',
    styleGuide: row?.styleGuide ?? null,
    instructions: row?.instructions ?? null,
    cacheEnabled: row?.cacheEnabled ?? true,
    cacheTtlDays: row?.cacheTtlDays ?? 30,
    jobRetentionDays: row?.jobRetentionDays ?? 30,
    webhookUrl: row?.webhookUrl ?? null,
    encryptedWebhookSecret: row?.encryptedWebhookSecret ?? null,
    webhookSecretHint: row?.webhookSecretHint ?? null,
  };
}

export async function loadSettings(db: Database, organizationId: string): Promise<EffectiveSettings> {
  return effectiveSettings(await db.translationSettings.findUnique({ where: { organizationId } }));
}

export const LLM_LANGUAGES_SETTING = 'translation.llmLanguages';

/** Platform-wide language list offered for LLM translation engines. */
export async function loadLlmLanguages(db: Database): Promise<string[]> {
  const row = await db.systemSetting.findUnique({ where: { key: LLM_LANGUAGES_SETTING } });
  const value = row?.value;
  if (Array.isArray(value) && value.every((v) => typeof v === 'string') && value.length > 0) return value as string[];
  return [...DEFAULT_LLM_LANGUAGES];
}
