import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';
import { REPO_ROOT, testUrls } from './test-env';

/** Creates and migrates the test database, then empties it and the test Redis DB. */
export default async function setup() {
  const { databaseUrl, redisUrl, adminDatabaseUrl } = testUrls();
  const dbName = new URL(databaseUrl).pathname.slice(1);

  const admin = new pg.Client({ connectionString: adminDatabaseUrl });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  await admin.end();

  const databaseDir = path.join(REPO_ROOT, 'packages/database');
  execFileSync(path.join(databaseDir, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: databaseDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const { rows } = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'",
  );
  if (rows.length) await client.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} CASCADE`);
  await client.end();

  const redis = new Redis(redisUrl, { lazyConnect: true });
  await redis.connect();
  await redis.flushdb();
  redis.disconnect();
}
