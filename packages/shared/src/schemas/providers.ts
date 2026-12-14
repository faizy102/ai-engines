import { z } from 'zod';
import { MODEL_CAPABILITIES, MODEL_STATUSES, PROVIDER_HEALTH, PROVIDER_SCOPES, PROVIDER_TYPES } from '../enums';
import { isoDateTime } from './common';

export const providerDto = z.object({
  id: z.uuid(),
  scope: z.enum(PROVIDER_SCOPES),
  name: z.string(),
  type: z.enum(PROVIDER_TYPES),
  baseUrl: z.string(),
  hasApiKey: z.boolean(),
  /** Last four characters of the stored credential, for recognition only. */
  apiKeyHint: z.string().nullable(),
  isEnabled: z.boolean(),
  isSelfHosted: z.boolean(),
  timeoutMs: z.number().int(),
  maxConcurrency: z.number().int(),
  /** Self-hosted CPU providers share the global host inference pool (one slot by default). */
  usesHostPool: z.boolean(),
  defaultModelId: z.uuid().nullable(),
  fallbackModelId: z.uuid().nullable(),
  healthStatus: z.enum(PROVIDER_HEALTH),
  lastHealthCheckAt: isoDateTime.nullable(),
  lastHealthError: z.string().nullable(),
  modelCount: z.number().int(),
  canManage: z.boolean(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type ProviderDto = z.infer<typeof providerDto>;

const headerRecord = z
  .record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), z.string().max(1024))
  .refine((h) => Object.keys(h).length <= 20, 'At most 20 custom headers');

export const createProviderBody = z.object({
  scope: z.enum(PROVIDER_SCOPES).default('ORGANIZATION'),
  name: z.string().trim().min(1).max(80),
  type: z.enum(PROVIDER_TYPES),
  baseUrl: z.url().max(500),
  apiKey: z.string().min(1).max(500).optional(),
  isEnabled: z.boolean().default(true),
  isSelfHosted: z.boolean().optional(),
  usesHostPool: z.boolean().optional(),
  timeoutMs: z.number().int().min(1_000).max(600_000).default(120_000),
  maxConcurrency: z.number().int().min(1).max(64).default(1),
  headers: headerRecord.optional(),
});
export type CreateProviderBody = z.input<typeof createProviderBody>;

export const updateProviderBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    baseUrl: z.url().max(500),
    /** A string replaces the credential; null removes it; omitted keeps it. */
    apiKey: z.string().min(1).max(500).nullable(),
    isEnabled: z.boolean(),
    isSelfHosted: z.boolean(),
    usesHostPool: z.boolean(),
    timeoutMs: z.number().int().min(1_000).max(600_000),
    maxConcurrency: z.number().int().min(1).max(64),
    headers: headerRecord,
    defaultModelId: z.uuid().nullable(),
    fallbackModelId: z.uuid().nullable(),
  })
  .partial();
export type UpdateProviderBody = z.input<typeof updateProviderBody>;

export const testProviderResponse = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int(),
  message: z.string(),
  version: z.string().nullable(),
  modelsDiscovered: z.number().int().nullable(),
});
export type TestProviderResponse = z.infer<typeof testProviderResponse>;

export const syncModelsResponse = z.object({
  added: z.number().int(),
  updated: z.number().int(),
  markedMissing: z.number().int(),
  total: z.number().int(),
});
export type SyncModelsResponse = z.infer<typeof syncModelsResponse>;

// ---------- Models ----------

export const modelSettingsDto = z.object({
  /** Enable the model's thinking/reasoning mode (slow on CPU). */
  reasoning: z.boolean(),
  /** Ollama keep_alive, e.g. "5m"; null uses the platform default. */
  keepAlive: z.string().nullable(),
  temperature: z.number().min(0).max(2).nullable(),
});
export type ModelSettingsDto = z.infer<typeof modelSettingsDto>;

export const aiModelDto = z.object({
  id: z.uuid(),
  providerId: z.uuid(),
  providerName: z.string(),
  providerType: z.enum(PROVIDER_TYPES),
  providerScope: z.enum(PROVIDER_SCOPES),
  providerHealth: z.enum(PROVIDER_HEALTH),
  isSelfHosted: z.boolean(),
  name: z.string(),
  alias: z.string(),
  displayName: z.string(),
  capabilities: z.array(z.enum(MODEL_CAPABILITIES)),
  contextWindow: z.number().int(),
  maxOutputTokens: z.number().int(),
  isEnabled: z.boolean(),
  status: z.enum(MODEL_STATUSES),
  sizeBytes: z.number().nullable(),
  inputCostPer1M: z.number().nullable(),
  outputCostPer1M: z.number().nullable(),
  fallbackModelId: z.uuid().nullable(),
  settings: modelSettingsDto,
  /** Whether the current organization can send requests to it right now. */
  usable: z.boolean(),
  unusableReason: z.string().nullable(),
  canManage: z.boolean(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type AiModelDto = z.infer<typeof aiModelDto>;

export const listAiModelsQuery = z.object({
  capability: z.enum(MODEL_CAPABILITIES).optional(),
  /** Include disabled/unusable models (requires models:manage). */
  all: z.enum(['true', 'false']).optional(),
});

export const updateAiModelBody = z
  .object({
    displayName: z.string().trim().min(1).max(120),
    alias: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[A-Za-z0-9._:\/-]+$/, 'Letters, digits and . _ : / - only'),
    capabilities: z.array(z.enum(MODEL_CAPABILITIES)),
    contextWindow: z.number().int().min(512).max(2_000_000),
    maxOutputTokens: z.number().int().min(16).max(200_000),
    isEnabled: z.boolean(),
    inputCostPer1M: z.number().min(0).max(10_000).nullable(),
    outputCostPer1M: z.number().min(0).max(10_000).nullable(),
    fallbackModelId: z.uuid().nullable(),
    settings: modelSettingsDto.partial(),
  })
  .partial();
export type UpdateAiModelBody = z.input<typeof updateAiModelBody>;

// ---------- Ollama administration (platform super admin) ----------

export const ollamaModelName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._\-\/:]+$/, 'Invalid model name');

export const ollamaPullBody = z.object({ model: ollamaModelName });
export const ollamaModelBody = z.object({ model: ollamaModelName });

export const ollamaRunningModelDto = z.object({
  name: z.string(),
  sizeBytes: z.number(),
  sizeVramBytes: z.number(),
  contextLength: z.number().nullable(),
  expiresAt: isoDateTime.nullable(),
});
export type OllamaRunningModelDto = z.infer<typeof ollamaRunningModelDto>;

export const ollamaStatusDto = z.object({
  reachable: z.boolean(),
  version: z.string().nullable(),
  running: z.array(ollamaRunningModelDto),
  pullAllowlist: z.array(z.string()),
  error: z.string().nullable(),
});
export type OllamaStatusDto = z.infer<typeof ollamaStatusDto>;

export const ollamaPullJobDto = z.object({
  id: z.string(),
  model: z.string(),
  state: z.enum(['waiting', 'active', 'completed', 'failed']),
  status: z.string().nullable(),
  completedBytes: z.number().nullable(),
  totalBytes: z.number().nullable(),
  error: z.string().nullable(),
  createdAt: isoDateTime,
  finishedAt: isoDateTime.nullable(),
});
export type OllamaPullJobDto = z.infer<typeof ollamaPullJobDto>;
