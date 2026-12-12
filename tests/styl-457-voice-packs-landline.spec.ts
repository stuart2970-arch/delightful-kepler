import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createTestUser, type TestUserSession } from './test-auth-helper';
import { listSlidingTiers } from '../src/lib/billing/sliding-addon-tiers';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ISOLATED_TENANT = '45700000-0000-4000-8000-000000000457';
const LEDGER_TAG = 'styl-457-landline-voice';

test.describe('STYL-457 voice packs and landline monthly allowance', () => {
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
      company_name: 'STYL-457 Voice Test',
      slug: 'styl-457-voice-457b',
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

  test('voice pack catalogue returns priced sliding tiers for checkout', async ({ request }) => {
    const res = await request.get('/api/billing/addons?category=voice_pack');
    expect(res.status()).toBe(200);
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.addons || [];
    const voicePack = list.find((item: { id?: string }) => item.id === 'voice_pack_20');
    expect(voicePack).toBeTruthy();
    expect(voicePack.price_step_pence).toBe(100);
    const tiers = listSlidingTiers(voicePack);
    expect(tiers.length).toBe(26);
    expect(tiers[0].pricePence).toBe(1499);
    expect(tiers[1].pricePence).toBe(1599);
    expect(tiers[tiers.length - 1].pricePence).toBe(3999);
    expect(tiers[0].voiceMinutes).toBe(30);
    expect(tiers[tiers.length - 1].voiceMinutes).toBe(130);

    const checkoutProbe = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      data: {
        addonCatalogId: 'voice_pack_20',
        customPricePence: tiers[0].pricePence,
        customVoiceMinutes: tiers[0].voiceMinutes,
      },
    });
    expect([200, 409]).toContain(checkoutProbe.status());
    if (checkoutProbe.status() === 200) {
      const checkout = await checkoutProbe.json();
      expect(checkout.clientSecret || checkout.url || checkout.sessionId).toBeTruthy();
    }
  });

  test('sms pack catalogue and billing One-off section show £5.99–£14.99 sliding tiers (STYL-457)', async ({ page, request }) => {
    const res = await request.get('/api/billing/addons?category=sms_pack');
    expect(res.status()).toBe(200);
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.addons || [];
    const smsPack = list.find((item: { id?: string }) => item.id === 'sms_pack_100');
    expect(smsPack).toBeTruthy();
    expect(smsPack.price_step_pence).toBe(100);
    const tiers = listSlidingTiers(smsPack);
    expect(tiers.length).toBe(10);
    expect(tiers[0].pricePence).toBe(599);
    expect(tiers[tiers.length - 1].pricePence).toBe(1499);
    expect(tiers[0].sms).toBe(100);

    await page.goto('/login');
    await page.locator('input[type="email"]').fill(session.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await page.goto('/dashboard?tab=billing');
    await expect(page.getByRole('heading', { name: 'One-off packs' })).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('heading', { name: 'SMS Text Pack' })).toBeVisible();
    await expect(page.getByText('From £5.99').first()).toBeVisible();
    await page.getByRole('button', { name: /Purchase SMS Credits/i }).click();
    await expect(page.getByRole('heading', { name: 'SMS Credit Pack' })).toBeVisible();
    await expect(page.getByText('£5.99').first()).toBeVisible();
    await expect(page.getByText(/Purchase 100 messages for £5\.99/i)).toBeVisible();
  });

  test('landline invoice_addon minutes appear on billing and match monthly allowance', async ({ page }) => {
    await admin.from('usage_ledger').delete().eq('tenant_id', ISOLATED_TENANT);
    const now = new Date();
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));

    const { error: insertError } = await admin.from('usage_ledger').insert([
      {
        tenant_id: ISOLATED_TENANT,
        feature_id: 'voice_minutes',
        quantity: 25,
        usage_type: 'allocation',
        sector_tag: `invoice_addon:in_${LEDGER_TAG}:landline_addon:voice_minutes`,
        billing_period_start: now.toISOString(),
        expires_at: monthEnd.toISOString(),
        recorded_at: now.toISOString(),
      },
      {
        tenant_id: ISOLATED_TENANT,
        feature_id: 'voice_minutes',
        quantity: 4,
        usage_type: 'consumption',
        sector_tag: LEDGER_TAG,
        recorded_at: now.toISOString(),
      },
    ]);
    expect(insertError).toBeNull();

    await page.goto('/login');
    await page.locator('input[type="email"]').fill(session.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await page.goto('/dashboard?tab=billing');
    await expect(page.getByText('Shared Voice Minutes').first()).toBeVisible({ timeout: 20000 });

    await expect(page.getByText(/You have used all of your allocated Shared Voice Minutes/i)).toHaveCount(0);
    await expect(page.getByText('21 remaining')).toBeVisible();
    await expect(page.getByText('4 used')).toBeVisible();
  });
});