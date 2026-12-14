import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * Connection strings for the integration suite. Derived from the developer's .env so no extra
 * setup is needed, but always pointing at a separate database and Redis DB so a test run can
 * never touch development data. Override with TEST_DATABASE_URL / TEST_REDIS_URL.
 */
export function testUrls(): { databaseUrl: string; redisUrl: string; adminDatabaseUrl: string } {
  const envFile = path.join(repoRoot, '.env');
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

  const base = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error('Set DATABASE_URL (or TEST_DATABASE_URL) to run integration tests');
  const db = new URL(base);
  if (!process.env.TEST_DATABASE_URL) {
    const name = db.pathname.replace(/^\//, '') || 'xyai';
    db.pathname = `/${name.endsWith('_test') ? name : `${name}_test`}`;
  }
  const admin = new URL(db);
  admin.pathname = '/postgres';

  const redisBase = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://localhost:6379';
  const redis = new URL(redisBase);
  if (!process.env.TEST_REDIS_URL) redis.pathname = '/15';

  return { databaseUrl: db.toString(), redisUrl: redis.toString(), adminDatabaseUrl: admin.toString() };
}

export const REPO_ROOT = repoRoot;
