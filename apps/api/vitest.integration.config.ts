import { defineConfig } from 'vitest/config';

// Integration tests run the real Fastify app against real Postgres and Redis (a separate
// `<db>_test` database and Redis DB 15; see src/test/test-env.ts). Start them with
// `docker compose up -d postgres redis`. Files run one at a time because they share the DB.
export default defineConfig({
  test: {
    include: ['src/**/*.int.test.ts'],
    globalSetup: ['src/test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
