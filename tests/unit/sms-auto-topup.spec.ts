import { test, expect } from '@playwright/test';
import { autoTopupTenantPatch } from '../../src/lib/billing/bolt-on';
import { AUTO_TOPUP_LIVE_CHARGES_ENABLED } from '../../src/lib/billing/auto-topup-stripe';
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
    monthlyCapPence: 1499,
  });
  expect(voice?.voice_auto_topup).toBe(true);
  expect(voice?.voice_auto_topup_monthly_cap_pence).toBe(1499);
  expect(voice && 'sms_auto_topup' in voice).toBe(false);
});

test('SMS helpers delegate to the shared auto top-up Stripe guard', () => {
  const enabled = { [AUTO_TOPUP_LIVE_CHARGES_ENABLED]: 'true' };
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', enabled)).toBe('live');
  expect(smsAutoTopupLiveChargesEnabled(enabled)).toBe(true);
  expect(smsAutoTopupAcceptsStripeKey('sk_live_example', {})).toBe('refuse');
});
