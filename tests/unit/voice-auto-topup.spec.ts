import { test, expect } from '@playwright/test';
import { autoTopupTenantPatch } from '../../src/lib/billing/bolt-on';
import {
  clampVoiceAutoTopupCap,
  voiceAutoTopupCrossingKey,
  voiceAutoTopupHardCeilingPence,
  voiceAutoTopupPatchFromBody,
  voicePackTier,
} from '../../src/lib/voice/voice-auto-topup';

const catalog = {
  monthly_price_pence: 1499,
  max_price_pence: 3999,
  price_step_pence: 100,
  included_voice_minutes: 30,
  max_voice_minutes: 130,
};

test('voice auto top-up cap defaults to one pack and cannot exceed three catalogue packs', () => {
  const pack = voicePackTier(catalog, 30);
  const top = voicePackTier(catalog, 130);
  expect(pack?.pricePence).toBe(1499);
  expect(top?.pricePence).toBe(3999);
  expect(voiceAutoTopupHardCeilingPence(catalog)).toBe(11997);
  expect(clampVoiceAutoTopupCap({
    requestedCapPence: null,
    packPricePence: 1499,
    catalogueMaxPricePence: 3999,
  })).toBe(1499);
  expect(voiceAutoTopupCrossingKey('47500000-0000-4000-8000-000000000475', 28, new Date('2026-01-15T23:30:00.000Z')))
    .toBe('2026-01:47500000-0000-4000-8000-000000000475:28');
});

test('enabling voice auto top-up needs a catalogue pack', () => {
  const missing = voiceAutoTopupPatchFromBody({ voice_auto_topup: true, voice_auto_topup_threshold: 10 }, catalog);
  expect(missing.ok).toBe(false);
  const enabled = voiceAutoTopupPatchFromBody({
    voice_auto_topup: true,
    voice_auto_topup_threshold: 10,
    voice_auto_topup_amount: 30,
  }, catalog);
  expect(enabled.ok).toBe(true);
  if (enabled.ok) {
    expect(enabled.patch).toEqual({
      voice_auto_topup: true,
      voice_auto_topup_threshold: 10,
      voice_auto_topup_amount: 30,
      voice_auto_topup_monthly_cap_pence: 1499,
    });
  }
});

test('a voice checkout preference does not write SMS auto top-up columns', () => {
  const voice = autoTopupTenantPatch({
    category: 'voice_pack',
    autoTopup: true,
    threshold: 15,
    voiceMinutes: 30,
    sms: 0,
    pricePence: 1499,
    monthlyCapPence: 2998,
  });
  expect(voice).toEqual({
    voice_auto_topup: true,
    voice_auto_topup_threshold: 15,
    voice_auto_topup_amount: 30,
    voice_auto_topup_monthly_cap_pence: 2998,
  });
  expect(voice && 'sms_auto_topup' in voice).toBe(false);
});