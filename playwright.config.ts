import { defineConfig, devices } from '@playwright/test';
import { WEB_PORT } from './e2e/support/env.js';

/**
 * Journeys through the built web app against a real API, worker and database.
 * Run `npm run test:e2e`, which builds first. See e2e/global-setup.ts for the servers needed.
 */
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/.results',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env['CI']),
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    viewport: { width: 1366, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // The installed Edge is used on a developer machine, so no browser download is needed.
  projects: [{
    name: 'chromium',
    use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 }, ...(process.env['CI'] ? {} : { channel: 'msedge' }) },
  }],
});
