import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { autoTopupTenantPatch } from '../../src/lib/billing/bolt-on';
import {
  clampSmsAutoTopupCap,
  smsAutoTopupAcceptsStripeKey,
  smsAutoTopupCrossingKey,
  smsAutoTopupHardCeilingPence,
  smsAutoTopupLiveChargesEnabled,
  smsAutoTopupPatchFromBody,
  smsPackTier,
} from '../../src/lib/sms/sms-auto-topup';

const catalog = {
  monthly_price_pence: 599,
  max_price_pence: 1499,
  price_step_pence: 100,
  included_sms: 100,
  max_sms: 550,
};

test('SMS auto top-up cap is one pack by default and at most three catalogue packs', () => {
  const pack = smsPackTier(catalog, 100);
  const top = smsPackTier(catalog, 550);
  expect(pack?.pricePence).toBe(599);
  expect(pack?.sms).toBe(100);
  expect(top?.sms).toBe(550);
  expect(top?.pricePence).toBe(1499);
  expect(smsAutoTopupHardCeilingPence(catalog)).toBe(4497);
  expect(clampSmsAutoTopupCap({
    requestedCapPence: null,
    packPricePence: 599,
    catalogueMaxPricePence: 1499,
  })).toBe(599);
  expect(clampSmsAutoTopupCap({
    requestedCapPence: 1,
    packPricePence: 599,
    catalogueMaxPricePence: 1499,
  })).toBe(599);
  expect(clampSmsAutoTopupCap({
    requestedCapPence: 100_000,
    packPricePence: 599,
    catalogueMaxPricePence: 1499,
  })).toBe(4497);
  expect(smsAutoTopupCrossingKey('46900000-0000-4000-8000-000000000469', 90, new Date('2026-01-15T23:30:00.000Z')))
    .toBe('2026-01:46900000-0000-4000-8000-000000000469:90');
});

test('enabling SMS auto top-up needs a catalogue pack and ignores a client price', () => {
  const missing = smsAutoTopupPatchFromBody({ sms_auto_topup: true, sms_auto_topup_threshold: 20 }, catalog);
  expect(missing.ok).toBe(false);
  const enabled = smsAutoTopupPatchFromBody({
    sms_auto_topup: true,
    sms_auto_topup_threshold: 20,
    sms_auto_topup_pack_sms: 100,
    sms_auto_topup_price_pence: 1,
  }, catalog);
  expect(enabled.ok).toBe(true);
  if (enabled.ok) {
    expect(enabled.patch).toEqual({
      sms_auto_topup: true,
      sms_auto_topup_threshold: 20,
      sms_auto_topup_pack_sms: 100,
      sms_auto_topup_monthly_cap_pence: 599,
    });
  }
  const off = smsAutoTopupPatchFromBody({ sms_auto_topup: false }, catalog);
  expect(off.ok).toBe(true);
  if (off.ok) expect(off.patch).toEqual({ sms_auto_topup: false });
});

test('an SMS checkout preference does not write voice auto top-up columns', () => {
  const sms = autoTopupTenantPatch({
    category: 'sms_pack',
    autoTopup: true,
    threshold: 20,
    voiceMinutes: 0,
    sms: 100,
    pricePence: 599,
    monthlyCapPence: 1198,
  });
  expect(sms).toEqual({
    sms_auto_topup: true,
    sms_auto_topup_threshold: 20,
    sms_auto_topup_pack_sms: 100,
    sms_auto_topup_monthly_cap_pence: 1198,
  });
  expect(sms && 'voice_auto_topup' in sms).toBe(false);
  const voice = autoTopupTenantPatch({
    category: 'voice_pack',
    autoTopup: true,
    threshold: 15,
    voiceMinutes: 20,
    sms: 0,
    pricePence: 1499,
    monthlyCapPence: null,
  });
  expect(voice?.voice_auto_topup).toBe(true);
  expect(voice && 'sms_auto_topup' in voice).toBe(false);
});

const productionHost = {
  NODE_ENV: 'production',
  NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
  SMS_AUTO_TOPUP_LIVE_CHARGES: 'true',
};

test('live auto top-up charges only on the production app when the switch is on', () => {
  expect(smsAutoTopupAcceptsStripeKey('sk_test_example', {})).toBe('test');
  expect(smsAutoTopupAcceptsStripeKey('rk_test_example', {})).toBe('test');
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', productionHost)).toBe('live');
  expect(smsAutoTopupAcceptsStripeKey('rk_live_example', productionHost)).toBe('live');
  expect(smsAutoTopupLiveChargesEnabled({
    ...productionHost,
    APP_ENV: 'staging',
  })).toBe(true);

  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {
    ...productionHost,
    SMS_AUTO_TOPUP_LIVE_CHARGES: '',
  })).toBe('refuse');
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {
    ...productionHost,
    NODE_ENV: 'development',
  })).toBe('refuse');
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {
    ...productionHost,
    NEXT_PUBLIC_APP_URL: 'https://staging.styleflo.ai',
  })).toBe('refuse');
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {
    ...productionHost,
    PLAYWRIGHT_TEST: 'true',
  })).toBe('refuse');
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {
    ...productionHost,
    CI: 'true',
  })).toBe('refuse');
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {
    ...productionHost,
    APP_ENV: 'test',
  })).toBe('refuse');
  expect(smsAutoTopupAcceptsStripeKey('sk_test_mock', { PLAYWRIGHT_TEST: 'true' })).toBe('mock');
  expect(smsAutoTopupAcceptsStripeKey('', { PLAYWRIGHT_TEST: 'true' })).toBe('mock');
});

test('App Hosting config does not turn on live text auto top-up', () => {
  const root = process.cwd();
  for (const file of ['apphosting.yaml', 'apphosting.staging.yaml']) {
    const text = readFileSync(join(root, file), 'utf8');
    expect(text, file).not.toMatch(/SMS_AUTO_TOPUP_LIVE_CHARGES\s*[:=]\s*["']?true/);
  }
});
