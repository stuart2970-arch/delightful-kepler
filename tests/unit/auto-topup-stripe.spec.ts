import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import {
  AUTO_TOPUP_LIVE_CHARGES_ENABLED,
  autoTopupAcceptsStripeKey,
  autoTopupLiveChargesEnabled,
} from '../../src/lib/billing/auto-topup-stripe';

const liveEnabled = {
  [AUTO_TOPUP_LIVE_CHARGES_ENABLED]: 'true',
  NEXT_PUBLIC_APP_URL: 'https://staging.styleflo.ai',
};

test('auto top-up Stripe key guard allows test keys and gates live keys on the switch', () => {
  expect(autoTopupAcceptsStripeKey('sk_test_example', {})).toBe('test');
  expect(autoTopupAcceptsStripeKey('rk_test_example', {})).toBe('test');
  expect(autoTopupAcceptsStripeKey('sk_live_example', liveEnabled)).toBe('live');
  expect(autoTopupAcceptsStripeKey('rk_live_example', liveEnabled)).toBe('live');
  expect(autoTopupLiveChargesEnabled(liveEnabled)).toBe(true);

  expect(autoTopupAcceptsStripeKey('sk_live_example', { ...liveEnabled, [AUTO_TOPUP_LIVE_CHARGES_ENABLED]: '' })).toBe('refuse');
  expect(autoTopupAcceptsStripeKey('sk_live_example', {
    ...liveEnabled,
    PLAYWRIGHT_TEST: 'true',
  })).toBe('refuse');
  expect(autoTopupAcceptsStripeKey('sk_live_example', {
    ...liveEnabled,
    CI: 'true',
  })).toBe('refuse');
  expect(autoTopupAcceptsStripeKey('sk_test_mock', { PLAYWRIGHT_TEST: 'true' })).toBe('mock');
  expect(autoTopupAcceptsStripeKey('', { PLAYWRIGHT_TEST: 'true' })).toBe('mock');
});

test('App Hosting keeps live auto top-up charges off staging; prod leaves the switch unset', () => {
  const root = process.cwd();
  const staging = readFileSync(join(root, 'apphosting.staging.yaml'), 'utf8');
  expect(staging).toMatch(/AUTO_TOPUP_LIVE_CHARGES_ENABLED[\s\S]*value:\s*"false"/);
  const prod = readFileSync(join(root, 'apphosting.yaml'), 'utf8');
  expect(prod).not.toMatch(/AUTO_TOPUP_LIVE_CHARGES_ENABLED\s*[:=]\s*["']?true/);
});