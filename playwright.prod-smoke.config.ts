import { defineConfig, devices } from '@playwright/test';

const appBaseUrl = (process.env.PROD_SMOKE_APP_URL || 'https://app.styleflo.ai').replace(/\/$/, '');

/**
 * STYL-372: read-only production smoke — manual workflow_dispatch only.
 * Does not start a local web server; never enables PLAYWRIGHT_TEST mocks.
 */
export default defineConfig({
  testDir: './tests',
  testMatch: 'styl-372-prod-smoke.spec.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: 2,
  reporter: [['html', { open: 'never' }]],
  use: {
    baseURL: appBaseUrl,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});