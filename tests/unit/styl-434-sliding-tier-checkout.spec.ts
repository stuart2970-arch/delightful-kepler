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

test.describe('STYL-434 sliding catalogue tiers', () => {
  test('lists every step from the catalogue without hard-coded prices', () => {
    const tiers = listSlidingTiers(LANDLINE);
    expect(tiers.length).toBeGreaterThan(1);
    expect(tiers[0].pricePence).toBe(899);
    expect(tiers[0].voiceMinutes).toBe(17);
    expect(tiers[tiers.length - 1].pricePence).toBe(1999);
    expect(tiers[tiers.length - 1].voiceMinutes).toBe(30);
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