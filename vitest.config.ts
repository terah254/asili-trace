import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const resolve = {
  alias: {
    // Test against source so the tests work without building the shared package first.
    '@asili-trace/shared': fileURLToPath(
      new URL('./packages/shared/src/index.ts', import.meta.url),
    ),
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve,
        test: {
          name: 'unit',
          // Playwright specs live in apps/web/e2e and are run by `pnpm test:e2e`.
          include: ['{apps,packages}/*/test/**/*.test.ts'],
          exclude: ['apps/api/test/integration/**'],
        },
      },
      {
        resolve,
        test: {
          name: 'integration',
          include: ['apps/api/test/integration/**/*.test.ts'],
          // Needs TEST_DATABASE_URL. Without a database, these tests fail. They are never skipped.
          globalSetup: ['apps/api/test/integration/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
