import { test, expect } from '@playwright/test';
import {
  listSlidingTiers,
  resolveSlidingCheckoutFromCatalog,
} from '../../src/lib/billing/sliding-addon-tiers';

const LANDLINE = {
  monthly_price_pence: 899,
  max_price_pence: 1999,
  price_step_pence: 100,
  included_voice_minutes: 17,
  max_voice_minutes: 30,
};

/** Production-aligned voice_pack_20 catalogue (STYL-457). */
const VOICE_PACK_20 = {
  monthly_price_pence: 1499,
  max_price_pence: 3999,
  price_step_pence: 100,
  included_voice_minutes: 30,
  max_voice_minutes: 130,
};

test.describe('STYL-434 sliding catalogue tiers', () => {
  test('lists every step from the catalogue without hard-coded prices', () => {
    const tiers = listSlidingTiers(LANDLINE);
    expect(tiers.length).toBeGreaterThan(1);
    expect(tiers[0].pricePence).toBe(899);
    expect(tiers[0].voiceMinutes).toBe(17);
    expect(tiers[tiers.length - 1].pricePence).toBe(1999);
    expect(tiers[tiers.length - 1].voiceMinutes).toBe(30);
  });

  test('voice_pack_20 uses £1 steps across 30–130 minutes (prod catalogue)', () => {
    const tiers = listSlidingTiers(VOICE_PACK_20);
    expect(tiers).toHaveLength(26);
    expect(tiers[0].pricePence).toBe(1499);
    expect(tiers[1].pricePence).toBe(1599);
    expect(tiers[tiers.length - 1].pricePence).toBe(3999);

    const mid = resolveSlidingCheckoutFromCatalog(VOICE_PACK_20, 2499);
    expect(mid.ok).toBe(true);
    if (mid.ok) {
      expect(mid.pricePence).toBe(2499);
    }

    const offStep = resolveSlidingCheckoutFromCatalog(VOICE_PACK_20, 2549);
    expect(offStep.ok).toBe(false);
  });

  test('resolveSlidingCheckoutFromCatalog rejects tampered off-tier amounts', () => {
    const ok = resolveSlidingCheckoutFromCatalog(LANDLINE, 999);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.pricePence).toBe(999);
      expect(ok.voiceMinutes).toBeGreaterThan(17);
    }

    const bad = resolveSlidingCheckoutFromCatalog(LANDLINE, 950);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toMatch(/tier|step/i);
    }
  });
});