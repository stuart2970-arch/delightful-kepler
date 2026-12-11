import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { listSlidingTiers } from '../src/lib/billing/sliding-addon-tiers';
import { BATCH2_SMS_ALLOWANCE_RUNOUT } from '../src/lib/email/system/templates/batch-2';
import { evaluateSmsReminderAllowance } from '../src/lib/sms/sms-runout';
import { createTestUser, type TestUserSession } from './test-auth-helper';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TENANT = '46800000-0000-4000-8000-000000000468';

test.describe('STYL-468 SMS packs on sale and texts run out', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let session: TestUserSession;

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    const { error: tenantError } = await admin.from('tenants').upsert({
      id: TENANT,
      tenant_id: TENANT,
      company_name: 'STYL-468 Texts',
      slug: 'styl-468-texts',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
    });
    expect(tenantError).toBeNull();
    session = await createTestUser({ tenantId: TENANT, role: 'owner' });
  });

  test.afterAll(async () => {
    if (admin) {
      await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
      await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
      await admin.from('profiles').delete().eq('tenant_id', TENANT);
      await admin.from('tenants').delete().eq('id', TENANT);
    }
    if (session) await session.cleanup();
  });

  async function seedSms(allocated: number, consumed: number) {
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const rows: Record<string, unknown>[] = [];
    if (allocated > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: 'sms_messages',
        quantity: allocated,
        usage_type: 'allocation',
        sector_tag: `one_off:styl468-${Date.now()}:sms_messages`,
        expires_at: expires.toISOString(),
        billing_period_start: now.toISOString(),
        recorded_at: now.toISOString(),
      });
    }
    if (consumed > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: 'sms_messages',
        quantity: consumed,
        usage_type: 'consumption',
        sector_tag: 'styl468-consumption',
        recorded_at: now.toISOString(),
      });
    }
    if (rows.length > 0) {
      const { error } = await admin.from('usage_ledger').insert(rows);
      expect(error).toBeNull();
    }
  }

  async function runoutEmailCount() {
    const { data, error } = await admin
      .from('system_email_log')
      .select('id, template_key')
      .eq('tenant_id', TENANT)
      .eq('template_key', BATCH2_SMS_ALLOWANCE_RUNOUT);
    expect(error).toBeNull();
    return (data || []).length;
  }

  test('SMS pack checkout is a one-off payment with catalogue tiers', async ({ request }) => {
    const res = await request.get('/api/billing/addons?category=sms_pack');
    expect(res.status()).toBe(200);
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.addons || [];
    const smsPack = list.find((item: { id?: string }) => item.id === 'sms_pack_100');
    expect(smsPack).toBeTruthy();
    const tiers = listSlidingTiers(smsPack);
    expect(tiers[0].pricePence).toBe(599);
    expect(tiers[tiers.length - 1].pricePence).toBe(1499);
    expect(tiers[0].sms).toBe(100);
    expect(tiers[tiers.length - 1].sms).toBe(550);
    expect(tiers[1].sms - tiers[0].sms).toBe(50);
    expect(smsPack.max_sms).toBe(550);

    const checkoutRes = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      data: {
        addonCatalogId: 'sms_pack_100',
        customPricePence: tiers[0].pricePence,
        customSms: tiers[0].sms,
      },
    });
    expect(checkoutRes.status()).toBe(200);
    const checkout = await checkoutRes.json();
    expect(checkout.embedded).toBe(true);
    expect(checkout.clientSecret || checkout.client_secret).toBeTruthy();
    expect(checkout.mode).toBe('payment');
    expect(checkout.subscription_data).toBeUndefined();
    expect(checkout.metadata?.is_one_off).toBe('true');
    expect(String(checkout.packDescription || '').toLowerCase()).toContain('one-off');
    expect(String(checkout.packDescription || '').toLowerCase()).not.toContain('subscription');
    expect(JSON.stringify(checkout.metadata || {}).toLowerCase()).not.toContain('subscription');
  });

  test('80% of texts shows the capacity warning and reminders stay on', async ({ page }) => {
    await seedSms(100, 80);
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(session.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await page.goto('/dashboard?tab=billing');
    await expect(page.getByText(/You have now used 80% of your allocated texts/i)).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('sms-reminders-paused')).toHaveCount(0);
    expect(await runoutEmailCount()).toBe(0);
  });

  test('at zero texts reminders skip, the banner sells a pack, and the email is once per period', async ({ page, request }) => {
    await seedSms(100, 100);

    const first = await evaluateSmsReminderAllowance(TENANT, 1, admin);
    expect(first.allowed).toBe(false);
    expect(first.skipReason).toBe('no texts left');
    expect(await runoutEmailCount()).toBe(1);

    const second = await evaluateSmsReminderAllowance(TENANT, 1, admin);
    expect(second.allowed).toBe(false);
    expect(second.skipReason).toBe('no texts left');
    expect(await runoutEmailCount()).toBe(1);

    await page.goto('/login');
    await page.locator('input[type="email"]').fill(session.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await page.goto('/dashboard?tab=billing');
    const paused = page.getByTestId('sms-reminders-paused');
    await expect(paused).toBeVisible({ timeout: 20000 });
    await expect(paused).toContainText('Reminders paused: buy a text pack');
    await paused.getByRole('button', { name: 'Buy a text pack' }).click();
    const purchase = page.getByTestId('sms-pack-purchase');
    await expect(purchase).toBeVisible();
    await expect(purchase.getByRole('heading', { name: 'SMS Credit Pack' })).toBeVisible();
    await expect(purchase.getByText(/Purchase 100 messages for £5\.99/i)).toBeVisible();
    await expect(purchase.getByText(/subscription/i)).toHaveCount(0);

    const tiersRes = await request.get('/api/billing/addons?category=sms_pack');
    const tiersBody = await tiersRes.json();
    const tiers = listSlidingTiers((Array.isArray(tiersBody) ? tiersBody : []).find((item: { id?: string }) => item.id === 'sms_pack_100'));
    const checkoutRes = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${session.token}`,
        'Content-Type': 'application/json',
      },
      data: {
        addonCatalogId: 'sms_pack_100',
        customPricePence: tiers[0].pricePence,
        customSms: tiers[0].sms,
      },
    });
    expect(checkoutRes.status()).toBe(200);

    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const { error: grantError } = await admin.from('usage_ledger').insert({
      tenant_id: TENANT,
      feature_id: 'sms_messages',
      quantity: 100,
      usage_type: 'allocation',
      sector_tag: `one_off:styl468-grant-${Date.now()}:sms_messages`,
      expires_at: expires.toISOString(),
      billing_period_start: now.toISOString(),
      recorded_at: now.toISOString(),
    });
    expect(grantError).toBeNull();

    const afterGrant = await evaluateSmsReminderAllowance(TENANT, 1, admin);
    expect(afterGrant.allowed).toBe(true);
    expect(afterGrant.skipReason).toBeUndefined();
    expect(await runoutEmailCount()).toBe(1);
  });
});
