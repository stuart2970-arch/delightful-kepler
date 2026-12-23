import { test, expect } from '@playwright/test';
import { waitForDashboardHydration } from './helpers/wait-for-dashboard-hydration';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAdmin = serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

test.describe('WA-10 WhatsApp dashboard usage card', () => {
  const stamp = Date.now();
  const ownerEmail = `wa10.owner.${stamp}@test.styleflo.ai`;
  const password = 'password123';
  let tenantId: string | null = null;
  let ownerUserId: string | null = null;
  let ownerToken = '';

  test.beforeAll(async () => {
    if (!supabaseAdmin) throw new Error('Local Supabase service role is required');

    const { data: tenant, error } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA10 Salon ${stamp}`,
        domain: `wa10-${stamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    if (error || !tenant) throw new Error(error?.message || 'tenant insert failed');
    tenantId = tenant.id;

    await supabaseAdmin.from('tenant_active_addons').insert({
      tenant_id: tenantId,
      addon_catalog_id: 'whatsapp_addon',
      is_active: true,
    });
    await supabaseAdmin.from('usage_ledger').insert({
      tenant_id: tenantId,
      feature_id: 'whatsapp_messages',
      quantity: 400,
      usage_type: 'consumption',
      recorded_at: new Date().toISOString(),
    });
    await supabaseAdmin.from('whatsapp_accounts').insert({
      tenant_id: tenantId,
      waba_id: `waba_wa10_${stamp}`,
      phone_number_id: `phone_wa10_${stamp}`,
      display_phone: '+447700900888',
      display_name: `WA10 Salon ${stamp}`,
      mode: 'cloud',
      status: 'connected',
    });

    const { data: owner } = await supabaseAdmin.auth.admin.createUser({
      email: ownerEmail,
      password,
      email_confirm: true,
    });
    ownerUserId = owner?.user?.id || null;
    if (ownerUserId) {
      await supabaseAdmin.from('profiles').upsert({
        id: ownerUserId,
        role: 'owner',
        tenant_id: tenantId,
      });
    }

    const { data: login } = await supabaseAdmin.auth.signInWithPassword({ email: ownerEmail, password });
    ownerToken = login.session?.access_token || '';
  });

  test.afterAll(async () => {
    if (!supabaseAdmin || !tenantId) return;
    await supabaseAdmin.from('usage_ledger').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('tenant_active_addons').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('whatsapp_accounts').delete().eq('tenant_id', tenantId);
    if (ownerUserId) await supabaseAdmin.auth.admin.deleteUser(ownerUserId);
    await supabaseAdmin.from('tenants').delete().eq('id', tenantId);
  });

  test('usage API requires a signed-in user', async ({ request }) => {
    const res = await request.get('/api/whatsapp/usage');
    expect(res.status()).toBe(401);
  });

  test('usage API returns used, remaining, packs and the 80% alert', async ({ request }) => {
    const res = await request.get('/api/whatsapp/usage', {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.used).toBe(400);
    expect(body.remaining).toBe(100);
    expect(body.allocated).toBe(500);
    expect(body.packs).toBe(0);
    expect(body.alertLevel).toBe('warning');
    expect(body.runOut).toBe(false);
  });

  test('WhatsApp dashboard shows the usage card', async ({ page }) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(ownerEmail);
    await page.locator('input[type="password"]').fill(password);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await waitForDashboardHydration(page);

    await page.getByRole('button', { name: /WhatsApp & Meta/i }).click();
    const card = page.getByTestId('whatsapp-usage-card');
    await expect(card).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('whatsapp-usage-used')).toHaveText('400');
    await expect(page.getByTestId('whatsapp-usage-remaining')).toHaveText('100');
    await expect(page.getByTestId('whatsapp-usage-packs')).toHaveText('0');
    await expect(page.getByTestId('whatsapp-usage-alert')).toContainText('80%');
  });
});
