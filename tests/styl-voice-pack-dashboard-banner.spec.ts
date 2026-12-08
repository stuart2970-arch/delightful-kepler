import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createTestUser, type TestUserSession } from './test-auth-helper';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ISOLATED_TENANT = 'e3f60000-0000-4000-8000-00000000e3f6';
const LEDGER_TAG = 'styl-voice-pack-dashboard-e3f6';

test.describe('voice pack dashboard allowance banner', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let session: TestUserSession;

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    await admin.from('usage_ledger').delete().eq('tenant_id', ISOLATED_TENANT);

    const { error: tenantError } = await admin.from('tenants').upsert({
      id: ISOLATED_TENANT,
      tenant_id: ISOLATED_TENANT,
      company_name: 'Voice Pack Banner Test',
      slug: 'voice-pack-banner-e3f6',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
    });
    expect(tenantError).toBeNull();

    session = await createTestUser({ tenantId: ISOLATED_TENANT, role: 'owner' });
  });

  test.afterAll(async () => {
    if (admin) {
      await admin.from('usage_ledger').delete().eq('tenant_id', ISOLATED_TENANT);
      await admin.from('profiles').delete().eq('tenant_id', ISOLATED_TENANT);
      await admin.from('tenants').delete().eq('id', ISOLATED_TENANT);
    }
    if (session) await session.cleanup();
  });

  async function seedVoiceUsage(options: { packMinutes: number; consumed: number }) {
    await admin.from('usage_ledger').delete().eq('tenant_id', ISOLATED_TENANT);
    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const rows: Record<string, unknown>[] = [];
    if (options.packMinutes > 0) {
      rows.push({
        tenant_id: ISOLATED_TENANT,
        feature_id: 'voice_minutes',
        quantity: options.packMinutes,
        usage_type: 'allocation',
        sector_tag: `one_off:${LEDGER_TAG}:${Date.now()}:voice_minutes`,
        expires_at: expires.toISOString(),
        billing_period_start: now.toISOString(),
        recorded_at: now.toISOString(),
      });
    }
    if (options.consumed > 0) {
      rows.push({
        tenant_id: ISOLATED_TENANT,
        feature_id: 'voice_minutes',
        quantity: options.consumed,
        usage_type: 'consumption',
        sector_tag: LEDGER_TAG,
        recorded_at: now.toISOString(),
      });
    }
    if (rows.length > 0) {
      const { error } = await admin.from('usage_ledger').insert(rows);
      expect(error).toBeNull();
    }
  }

  async function loginAndOpenBilling(page: import('@playwright/test').Page) {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(session.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await page.goto('/dashboard?tab=billing');
    await expect(page.getByText('Shared Voice Minutes').first()).toBeVisible({ timeout: 20000 });
  }

  test('60-minute pack with 11 used shows no voice banner and 59 remaining', async ({ page }) => {
    await seedVoiceUsage({ packMinutes: 60, consumed: 11 });
    await loginAndOpenBilling(page);

    await expect(page.getByText(/You have used all of your allocated Shared Voice Minutes/i)).toHaveCount(0);
    await expect(page.getByText(/You have now used 80% of your allocated Shared Voice Minutes/i)).toHaveCount(0);
    await expect(page.getByText('59 remaining')).toBeVisible();
    await expect(page.getByText('11 used')).toBeVisible();
  });

  test('without pack, 11 used shows the used-up voice banner', async ({ page }) => {
    await seedVoiceUsage({ packMinutes: 0, consumed: 11 });
    await loginAndOpenBilling(page);

    await expect(page.getByText(/You have used all of your allocated Shared Voice Minutes/i)).toBeVisible();
    await expect(page.getByText(/11\s*\/\s*10/)).toBeVisible();
  });
});