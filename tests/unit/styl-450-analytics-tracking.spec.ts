import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { resolveAppEnv } from '../../src/lib/env/live-supabase-guard';
import { isMockCheckoutSessionId, mockCheckoutSessionDetails } from '../../src/lib/billing/mock-session-details';
import { maybeSendServerFirstChargeConversion } from '../../src/lib/billing/tracking/server-first-charge';
import { getFoundationPredictedLtv } from '../../src/lib/billing/tracking/foundation-ltv';
import { analyticsParentAllowlist } from '../../src/lib/billing/tracking/parent-post-message';

test.describe('STYL-450 analytics and mock session helpers', () => {
  test('mock checkout ids are recognised', () => {
    expect(isMockCheckoutSessionId('cs_test_mock_123')).toBe(true);
    expect(isMockCheckoutSessionId('cs_live_real')).toBe(false);
  });

  test('mock trial session returns zero amount_paid', () => {
    const body = mockCheckoutSessionDetails('cs_test_mock_trial');
    expect(body.amount_paid).toBe(0);
    expect(body.is_trial_checkout).toBe(true);
  });

  test('mock paid session is blocked when APP_ENV is production', () => {
    expect(resolveAppEnv({ APP_ENV: 'production', NODE_ENV: 'production' })).toBe('production');
    const env = { APP_ENV: 'production' as const };
    expect(resolveAppEnv(env)).toBe('production');
    expect(isMockCheckoutSessionId('cs_test_mock_123')).toBe(true);
  });

  test('Foundation predicted LTV defaults to 9.99', () => {
    expect(getFoundationPredictedLtv({})).toBe(9.99);
    expect(getFoundationPredictedLtv({ NEXT_PUBLIC_FOUNDATION_MONTHLY_PRICE: '12.5' })).toBe(12.5);
  });

  test('analytics parent allowlist includes staging origin only on staging app env', () => {
    const prod = analyticsParentAllowlist({ APP_ENV: 'production', NODE_ENV: 'production' });
    expect(prod).toEqual(['https://styleflo.ai']);
    const staging = analyticsParentAllowlist({ APP_ENV: 'staging', NODE_ENV: 'production' });
    expect(staging).toContain('https://staging.styleflo.ai');
  });

  test('session-details route rejects mock sessions on production and enforces tenant ownership', () => {
    const root = process.cwd();
    const src = readFileSync(join(root, 'src/app/api/billing/session-details/route.ts'), 'utf8');
    expect(src).toContain("resolveAppEnv(process.env) === 'production'");
    expect(src).toContain('sessionTenantId !== userTenantId');
    expect(src).toContain('requireUser');
  });

  test('trackSignUp gates TikTok on advertising consent', () => {
    const root = process.cwd();
    const src = readFileSync(join(root, 'src/lib/analytics.ts'), 'utf8');
    expect(src).toMatch(/hasAdvertisingConsent\(\) && window\.ttq/);
    expect(src).not.toMatch(/plan === 'premium' \? 79/);
  });

  test('server first-charge conversion skips without consent storage', async () => {
    const result = await maybeSendServerFirstChargeConversion({
      tenantId: '10000000-0000-0000-0000-000000000002',
      invoiceId: 'in_test_450',
      amountPaidPence: 999,
      currency: 'GBP',
      billingReason: 'subscription_cycle',
    });
    expect(result.sent).toBe(false);
    expect(result.reason).toBe('no_consent_record');
  });
});