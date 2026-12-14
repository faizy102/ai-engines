import fs from 'node:fs';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

/** "true"/"false"/"1"/"0"/"yes"/"no" → boolean. */
export const envBool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['true', '1', 'yes', 'on'].includes(v.trim().toLowerCase())));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

/** Settings every server process needs. Apps extend this with their own keys. */
export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  ENCRYPTION_KEYS: z.string().min(1, 'ENCRYPTION_KEYS is required'),
  ALLOW_PRIVATE_PROVIDER_URLS: envBool.default(false),
  OLLAMA_BASE_URL: optionalString,
  DEFAULT_CHAT_MODEL: z.string().default('qwen3.5:4b'),
  DEFAULT_EMBEDDING_MODEL: z.string().default('qwen3-embedding:0.6b'),
  OLLAMA_PULL_ALLOWLIST: csv,
  OLLAMA_KEEP_ALIVE: z.string().default('10m'),
  DEFAULT_CONTEXT_WINDOW: z.coerce.number().int().min(512).max(2_000_000).default(8192),
  DEFAULT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(16).max(200_000).default(2048),
  HOST_INFERENCE_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(1),
  INFERENCE_QUEUE_MAX_SIZE: z.coerce.number().int().min(1).max(10_000).default(20),
  INFERENCE_QUEUE_MAX_WAIT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(180_000),
});
export type BaseEnv = z.infer<typeof baseEnvSchema>;

/**
 * Loads the repository-root .env outside production (searching upwards from cwd), then
 * validates process.env. Fails fast with every problem listed.
 */
export function loadEnv<T extends z.ZodType>(schema: T): z.infer<T> {
  if (process.env.NODE_ENV !== 'production') {
    let dir = process.cwd();
    for (let i = 0; i < 5; i++) {
      const candidate = path.join(dir, '.env');
      if (fs.existsSync(candidate) && fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
        loadDotenv({ path: candidate, quiet: true });
        break;
      }
      dir = path.dirname(dir);
    }
  }
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return parsed.data;
}
