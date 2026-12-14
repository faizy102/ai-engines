import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Local development reads the repository-root .env; containers receive real environment variables.
const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../../.env'), quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // `prisma generate` needs no database, so a missing URL must not fail installs and image
    // builds. Commands that do connect (migrate, seed) fail loudly against this placeholder.
    url: process.env.DATABASE_URL ?? 'postgresql://unset:unset@127.0.0.1:1/DATABASE_URL_NOT_SET',
  },
});
