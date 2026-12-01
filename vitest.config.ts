import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Test against source so `npm test` works without a build step first.
      '@asili-trace/shared': fileURLToPath(
        new URL('./packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    // Playwright specs live in apps/web/e2e and are run by `pnpm test:e2e`.
    include: ['{apps,packages}/*/test/**/*.test.ts'],
  },
});
