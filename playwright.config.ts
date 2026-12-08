import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'path';

// Read from default ".env.test" file.
dotenv.config({ path: path.resolve(__dirname, '.env.test') });

const remoteBaseUrl = process.env.PLAYWRIGHT_BASE_URL?.replace(/\/$/, '');
const isRemoteTarget = Boolean(remoteBaseUrl);

// Workers do not always inherit dotenv-injected values; keep test bypass flags explicit for local runs.
if (!isRemoteTarget) {
  process.env.PLAYWRIGHT_TEST = process.env.PLAYWRIGHT_TEST || 'true';
}

/** Specs that require local Supabase, docker exec, or localhost guards — skipped when hitting a deployed URL (STYL-206). */
const REMOTE_TARGET_TEST_IGNORE = [
  '**/styl-202-db-reset-guard.spec.ts',
  '**/styl-202-seed-idempotent-reset.spec.ts',
  '**/styl-210-live-supabase-guard.spec.ts',
  '**/styl-263-batch2-deferred.spec.ts',
  '**/styl-263-batch2-system-emails.spec.ts',
  '**/styl-275-account-closure.spec.ts',
  '**/styl-371-visitor-legal-pages.spec.ts',
  '**/styl-372-prod-smoke.spec.ts',
];

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [['html', { open: 'never' }]],
  use: {
    baseURL: remoteBaseUrl || 'http://localhost:3001',
    trace: isRemoteTarget ? 'retain-on-failure' : 'on-first-retry',
  },
  ...(isRemoteTarget ? { testIgnore: REMOTE_TARGET_TEST_IGNORE } : {}),
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--disable-features=ThirdPartyCookieDeprecation,TrackingProtection3pcd',
          ],
        },
      },
    },
  ],
  ...(!isRemoteTarget
    ? {
        webServer: {
          command: 'npm run test:server',
          url: 'http://localhost:3001',
          reuseExistingServer: false,
          timeout: process.env.CI ? 180 * 1000 : 120 * 1000,
          env: {
            ...process.env,
            // The pre-push hook and CI give the Playwright process an 8GB heap.
            // Do not hand that same ceiling to the Next server. The signed-out
            // sweep compiles every API route, and two 8GB heaps get the machine
            // killed before the suite finishes.
            NODE_OPTIONS: '--max-old-space-size=2560',
            PLAYWRIGHT_TEST: 'true',
            // STYL-199: existing suites inject mockModelReply. Never set this on production.
            ALLOW_MOCK_REPLY: 'true',
            // High ceiling so the shared test IP is not blocked. Production omits this (default 20).
            AUTH_RATE_LIMIT_PER_IP: process.env.AUTH_RATE_LIMIT_PER_IP || '10000',
            APP_URL: process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3001',
            STRIPE_PORTAL_CONFIG_OWNER: process.env.STRIPE_PORTAL_CONFIG_OWNER || 'bpc_test_owner',
            STRIPE_PORTAL_CONFIG_ADMIN: process.env.STRIPE_PORTAL_CONFIG_ADMIN || 'bpc_test_admin',
            STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || 'sk_test_mock',
            NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY:
              process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || 'pk_test_mock',
            CRON_SECRET: process.env.CRON_SECRET || 'mock_cron_secret_for_local_testing',
            RWG_BOOKING_SERVER_USERNAME: process.env.RWG_BOOKING_SERVER_USERNAME || 'styleflo-rwg-test',
            RWG_BOOKING_SERVER_PASSWORD:
              process.env.RWG_BOOKING_SERVER_PASSWORD || 'styleflo-rwg-test-password',
          },
        },
      }
    : {}),
});