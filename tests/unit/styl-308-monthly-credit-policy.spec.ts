import { test, expect } from '@playwright/test';
import {
  endOfUtcMonth,
  isMonthlyAllowanceSectorTag,
  isPurchasedPackSectorTag,
  packExpiresAt,
  resolveAllocationExpiresAt,
} from '../../src/lib/billing/credit-allocation-policy';
import { loadMonthlyVoiceAllowanceInLedger, loadRolloverBalance } from '../../src/lib/entitlements';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const TENANT = '10000000-0000-0000-0000-000000000002';

test.describe('STYL-308 monthly allowances vs pack rollover', () => {
  test('sector tag helpers distinguish packs from monthly grants', () => {
    expect(isPurchasedPackSectorTag('one_off:cs_test:voice_minutes')).toBe(true);
    expect(isPurchasedPackSectorTag('plan_voice:in_123')).toBe(false);
    expect(isPurchasedPackSectorTag('invoice_addon:in_1:landline_addon:voice_minutes')).toBe(false);
    expect(isMonthlyAllowanceSectorTag('plan_voice:in_123')).toBe(true);
    expect(isMonthlyAllowanceSectorTag('invoice_addon:in_1:landline_addon:voice_minutes')).toBe(true);
  });

  test('pack allocations expire in three months; monthly grants expire at month end', () => {
    const now = new Date('2026-03-15T12:00:00.000Z');
    const packExpiry = resolveAllocationExpiresAt({
      sectorTag: 'one_off:cs_test:voice_minutes',
      now,
    });
    expect(new Date(packExpiry).getTime()).toBeGreaterThan(now.getTime());
    expect(packExpiry).toBe(packExpiresAt(now));

    const monthlyExpiry = resolveAllocationExpiresAt({
      sectorTag: 'plan_voice:in_march',
      billingPeriodStart: now.toISOString(),
      now,
    });
    expect(monthlyExpiry).toBe(endOfUtcMonth(now.toISOString(), now));
  });

  test.describe('with local Supabase', () => {
    test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires local Supabase');

    let admin: SupabaseClient;

    test.beforeAll(() => {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
      admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY || '', {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    });

    test.beforeEach(async () => {
      await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    });

    test.afterAll(async () => {
      await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    });

    test('getRolloverBalance includes only one_off pack voice allocations', async () => {
      const now = new Date().toISOString();
      await admin.from('usage_ledger').insert([
        {
          tenant_id: TENANT,
          feature_id: 'voice_minutes',
          quantity: 25,
          usage_type: 'allocation',
          sector_tag: 'one_off:styl308:voice_minutes',
          billing_period_start: now,
          expires_at: new Date(Date.now() + 90 * 86400000).toISOString(),
          recorded_at: now,
        },
        {
          tenant_id: TENANT,
          feature_id: 'voice_minutes',
          quantity: 10,
          usage_type: 'allocation',
          sector_tag: 'plan_voice:in_styl308',
          billing_period_start: now,
          expires_at: new Date(Date.now() + 90 * 86400000).toISOString(),
          recorded_at: now,
        },
      ]);

      const { balance } = await loadRolloverBalance(TENANT, admin);
      expect(balance.voice_minutes_allocated).toBe(25);
    });

    test('monthly voice ledger sum includes invoice_addon landline grants (STYL-457)', async () => {
      const now = new Date().toISOString();
      const monthEnd = new Date();
      monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
      monthEnd.setUTCHours(23, 59, 59, 999);
      await admin.from('usage_ledger').insert([
        {
          tenant_id: TENANT,
          feature_id: 'voice_minutes',
          quantity: 20,
          usage_type: 'allocation',
          sector_tag: 'invoice_addon:in_styl457:landline_addon:voice_minutes',
          billing_period_start: now,
          expires_at: monthEnd.toISOString(),
          recorded_at: now,
        },
      ]);

      const monthly = await loadMonthlyVoiceAllowanceInLedger(TENANT, admin);
      expect(monthly.quantity).toBe(20);
      const { balance } = await loadRolloverBalance(TENANT, admin);
      expect(balance.voice_minutes_allocated).toBe(0);
    });
  });
});