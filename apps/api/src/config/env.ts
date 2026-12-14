import { z } from 'zod';
import { baseEnvSchema, envBool, loadEnv } from '@xy/platform';

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

export const apiEnvSchema = baseEnvSchema.extend({
  API_HOST: z.string().default('0.0.0.0'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUST_PROXY: envBool.default(false),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim().replace(/\/$/, ''))
        .filter(Boolean),
    ),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  COOKIE_SECURE: envBool.default(false),
  API_KEY_PEPPER: z.string().min(32, 'API_KEY_PEPPER must be at least 32 characters'),
  ALLOW_SIGNUP: envBool.default(true),
  BOOTSTRAP_ADMIN_EMAIL: optional,
  BOOTSTRAP_ADMIN_PASSWORD: optional,
  RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_API_PER_MINUTE: z.coerce.number().int().min(1).default(120),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(): ApiEnv {
  return loadEnv(apiEnvSchema);
}

/** Non-fatal production misconfigurations, logged at startup. */
export function productionWarnings(env: ApiEnv): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const out: string[] = [];
  if (!env.COOKIE_SECURE) out.push('COOKIE_SECURE is false: refresh cookies will be sent over plain HTTP.');
  if (env.ALLOW_PRIVATE_PROVIDER_URLS) out.push('ALLOW_PRIVATE_PROVIDER_URLS is true: tenants can reach internal network URLs.');
  if (env.CORS_ORIGINS.some((o) => o.startsWith('http://') && !o.includes('localhost'))) {
    out.push('A CORS origin uses plain http.');
  }
  return out;
}
