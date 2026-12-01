import { defineConfig, devices } from '@playwright/test';

// Set E2E_BASE_URL to test a server that is already running, such as the Docker Compose one.
const externalUrl = process.env.E2E_BASE_URL;
// Set PLAYWRIGHT_CHANNEL (for example "msedge" or "chrome") to use an installed browser.
const channel = process.env.PLAYWRIGHT_CHANNEL;

export default defineConfig({
  testDir: './e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: externalUrl ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) },
    },
  ],
  ...(externalUrl
    ? {}
    : { webServer: { command: 'pnpm run start', url: 'http://127.0.0.1:3000' } }),
});
