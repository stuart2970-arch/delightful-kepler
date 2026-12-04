import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEV_SAFETY_OVERRIDE_NAME,
  DEV_SAFETY_OVERRIDE_VALUE,
  LIVE_SUPABASE_PROJECT_REF,
  STAGING_SUPABASE_PROJECT_REF,
  collectUnsafeValuesToWrite,
  evaluateDevSafety,
  formatDevSafetyFailure,
  isAllowedLocalDevSupabaseUrl,
  isDevSafetyEnforced,
  liveStripeKeyPrefix,
  mergeNextDevEnv,
} from '../../src/lib/env/dev-safety';

const root = process.cwd();
const SECRET = 'UNIQUE_STYL436_DO_NOT_PRINT';
const STAGING_URL = `https://${STAGING_SUPABASE_PROJECT_REF}.supabase.co`;
const LIVE_URL = `https://${LIVE_SUPABASE_PROJECT_REF}.supabase.co`;
const LOCAL_URL = 'http://127.0.0.1:54321';

function unsignedJwt(ref: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ iss: 'supabase', ref, role: 'anon' }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

const prodJwt = unsignedJwt(LIVE_SUPABASE_PROJECT_REF);
const stagingJwt = unsignedJwt(STAGING_SUPABASE_PROJECT_REF);

const baseDev = {
  NODE_ENV: 'development',
  APP_ENV: 'development',
  NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
  STRIPE_SECRET_KEY: 'sk_test_ok',
};

test.describe('STYL-436: dev-safety guard', () => {
  const rows: { name: string; env: Record<string, string | undefined>; allow: boolean }[] = [
    { name: 'sk_live_x', env: { ...baseDev, STRIPE_SECRET_KEY: `sk_live_${SECRET}` }, allow: false },
    { name: 'rk_live_x', env: { ...baseDev, STRIPE_SECRET_KEY: `rk_live_${SECRET}` }, allow: false },
    { name: 'sk_test_x', env: { ...baseDev, STRIPE_SECRET_KEY: 'sk_test_x' }, allow: true },
    { name: 'rk_test_x', env: { ...baseDev, STRIPE_SECRET_KEY: 'rk_test_x' }, allow: true },
    { name: 'empty stripe key', env: { ...baseDev, STRIPE_SECRET_KEY: '' }, allow: true },
    { name: 'prod URL', env: { ...baseDev, NEXT_PUBLIC_SUPABASE_URL: LIVE_URL }, allow: false },
    { name: 'staging URL', env: { ...baseDev, NEXT_PUBLIC_SUPABASE_URL: STAGING_URL }, allow: true },
    { name: 'local URL', env: { ...baseDev, NEXT_PUBLIC_SUPABASE_URL: LOCAL_URL }, allow: true },
    {
      name: 'prod-ref JWT',
      env: { ...baseDev, SUPABASE_SERVICE_ROLE_KEY: prodJwt },
      allow: false,
    },
    {
      name: 'staging-ref JWT',
      env: { ...baseDev, SUPABASE_SERVICE_ROLE_KEY: stagingJwt },
      allow: true,
    },
    {
      name: 'override correct',
      env: {
        ...baseDev,
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        [DEV_SAFETY_OVERRIDE_NAME]: DEV_SAFETY_OVERRIDE_VALUE,
      },
      allow: true,
    },
    {
      name: 'override wrong',
      env: {
        ...baseDev,
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        [DEV_SAFETY_OVERRIDE_NAME]: 'yes',
      },
      allow: false,
    },
    {
      name: 'override with CI=true',
      env: {
        ...baseDev,
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        [DEV_SAFETY_OVERRIDE_NAME]: DEV_SAFETY_OVERRIDE_VALUE,
        CI: 'true',
      },
      allow: false,
    },
    {
      name: 'production App Hosting (NODE_ENV=production, live Stripe)',
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
      },
      allow: true,
    },
    {
      name: 'production Cloud Run (APP_ENV unset)',
      env: {
        NODE_ENV: 'production',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        NEXT_PUBLIC_SUPABASE_URL: LIVE_URL,
      },
      allow: true,
    },
    {
      name: 'APP_ENV=test with live key',
      env: {
        NODE_ENV: 'test',
        APP_ENV: 'test',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
        NEXT_PUBLIC_SUPABASE_URL: LOCAL_URL,
      },
      allow: false,
    },
    {
      name: 'prod app URL',
      env: { ...baseDev, NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai' },
      allow: false,
    },
    {
      name: 'known live webhook secret name used as value',
      env: { ...baseDev, STRIPE_WEBHOOK_SECRET: 'STRIPE_WEBHOOK_SECRET_LIVE' },
      allow: false,
    },
  ];

  for (const row of rows) {
    test(`${row.name} => ${row.allow ? 'allow' : 'refuse'}`, () => {
      const result = evaluateDevSafety(row.env);
      expect(result.ok, row.name).toBe(row.allow);
      if (!result.ok) {
        const text = formatDevSafetyFailure(result.issues);
        expect(text).toContain('[STYL-436]');
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain(prodJwt);
        if (row.env.STRIPE_SECRET_KEY?.startsWith('sk_live_')) {
          expect(text).toContain('sk_live_…');
        }
        if (row.env.STRIPE_SECRET_KEY?.startsWith('rk_live_')) {
          expect(text).toContain('rk_live_…');
        }
      }
      if (row.allow && row.name === 'override correct') {
        expect(result.ok).toBe(true);
        expect(result.warning || '').toContain('WARNING');
        expect(result.warning || '').not.toContain(SECRET);
      }
    });
  }

  test('production NODE_ENV is not enforced even with APP_ENV=staging', () => {
    expect(
      isDevSafetyEnforced({
        NODE_ENV: 'production',
        APP_ENV: 'staging',
      }),
    ).toBe(false);
  });

  test('liveStripeKeyPrefix classifies live vs test', () => {
    expect(liveStripeKeyPrefix(`sk_live_${SECRET}`)).toBe('sk_live_');
    expect(liveStripeKeyPrefix(`rk_live_${SECRET}`)).toBe('rk_live_');
    expect(liveStripeKeyPrefix('sk_test_x')).toBeNull();
    expect(liveStripeKeyPrefix('rk_test_x')).toBeNull();
    expect(liveStripeKeyPrefix('')).toBeNull();
  });

  test('mergeNextDevEnv lets the shell win over .env.local', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'styl436-merge-'));
    try {
      writeFileSync(
        join(dir, '.env.local'),
        `STRIPE_SECRET_KEY=sk_test_from_file\nNEXT_PUBLIC_SUPABASE_URL=${STAGING_URL}\n`,
        'utf8',
      );
      const merged = mergeNextDevEnv(dir, {
        NODE_ENV: 'development',
        STRIPE_SECRET_KEY: `sk_live_${SECRET}`,
      });
      expect(merged.STRIPE_SECRET_KEY).toBe(`sk_live_${SECRET}`);
      expect(evaluateDevSafety({ ...merged, NODE_ENV: 'development' }).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test.describe('STYL-436: write-local-env URL and key checks', () => {
  test('staging ref and local are allowed; prod ref is refused', () => {
    expect(isAllowedLocalDevSupabaseUrl(STAGING_URL)).toBe(true);
    expect(isAllowedLocalDevSupabaseUrl(LOCAL_URL)).toBe(true);
    expect(isAllowedLocalDevSupabaseUrl(LIVE_URL)).toBe(false);
    expect(isAllowedLocalDevSupabaseUrl('https://other.supabase.co')).toBe(false);
  });

  test('live keys are refused; test keys are allowed', () => {
    expect(
      collectUnsafeValuesToWrite({ STRIPE_SECRET_KEY: `sk_live_${SECRET}` }).length,
    ).toBeGreaterThan(0);
    expect(
      collectUnsafeValuesToWrite({ STRIPE_SECRET_KEY: `rk_live_${SECRET}` }).length,
    ).toBeGreaterThan(0);
    expect(collectUnsafeValuesToWrite({ STRIPE_SECRET_KEY: 'sk_test_x' })).toEqual([]);
    expect(collectUnsafeValuesToWrite({ STRIPE_SECRET_KEY: 'rk_test_x' })).toEqual([]);
    const liveUrl = collectUnsafeValuesToWrite({
      NEXT_PUBLIC_SUPABASE_URL: LIVE_URL,
    });
    expect(liveUrl.length).toBeGreaterThan(0);
    expect(liveUrl[0].rule).toContain(LIVE_SUPABASE_PROJECT_REF);
    expect(JSON.stringify(liveUrl)).not.toContain(SECRET);
  });

  test('instrumentation and App Hosting stay production-safe', () => {
    const instrumentation = readFileSync(join(root, 'src/instrumentation.ts'), 'utf8');
    expect(instrumentation).toContain('assertDevSafety');
    expect(instrumentation).toContain('STYL-436');
    expect(instrumentation).not.toContain('process.exit');

    for (const rel of ['apphosting.yaml', 'apphosting.staging.yaml', '.env.example']) {
      const text = readFileSync(join(root, rel), 'utf8');
      expect(text, rel).not.toContain(`${DEV_SAFETY_OVERRIDE_NAME}=`);
      expect(text, rel).not.toContain(DEV_SAFETY_OVERRIDE_VALUE);
    }
  });
});
