import { test, expect } from '@playwright/test';
import { waitForDashboardHydration } from './helpers/wait-for-dashboard-hydration';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { META_MESSAGING_COMING_SOON_LABEL } from '../src/lib/channels/meta-messaging-status';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAdmin = serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

type Fixture = {
  email: string;
  password: string;
  tenantId: string | null;
  userId: string | null;
};

async function createOwnerTenant(options: { hasWhatsApp: boolean }): Promise<Fixture> {
  if (!supabaseAdmin) throw new Error('Local Supabase service role is required');

  const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const email = `wa-connect.${options.hasWhatsApp ? 'on' : 'off'}.${stamp}@test.styleflo.ai`;
  const password = 'Password123!';

  const { data: tenant, error: tenantError } = await supabaseAdmin
    .from('tenants')
    .insert({
      company_name: `WA Connect ${options.hasWhatsApp ? 'On' : 'Off'} ${stamp}`,
      domain: `wa-connect-${stamp}.styleflo.ai`,
      plan_tier: 'base_tier',
      is_active: true,
      subscription_status: 'active',
      has_whatsapp: options.hasWhatsApp,
    })
    .select('id')
    .single();
  if (tenantError || !tenant) {
    throw new Error(tenantError?.message || 'tenant insert failed');
  }

  if (options.hasWhatsApp) {
    await supabaseAdmin.from('tenant_active_addons').insert({
      tenant_id: tenant.id,
      addon_catalog_id: 'whatsapp_addon',
      is_active: true,
    });
    await supabaseAdmin.from('tenants').update({ has_whatsapp: true }).eq('id', tenant.id);
  }

  const { data: owner, error: ownerError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (ownerError || !owner?.user) {
    throw new Error(ownerError?.message || 'owner create failed');
  }

  await supabaseAdmin.from('profiles').upsert({
    id: owner.user.id,
    role: 'owner',
    tenant_id: tenant.id,
  });

  return { email, password, tenantId: tenant.id, userId: owner.user.id };
}

async function cleanupFixture(fixture: Fixture) {
  if (!supabaseAdmin || !fixture.tenantId) return;
  if (fixture.userId) {
    try {
      await supabaseAdmin.auth.admin.deleteUser(fixture.userId);
    } catch {}
  }
  await supabaseAdmin.from('tenant_active_addons').delete().eq('tenant_id', fixture.tenantId);
  await supabaseAdmin.from('tenants').delete().eq('id', fixture.tenantId);
}

async function signInToWhatsAppTab(page: import('@playwright/test').Page, fixture: Fixture) {
  await page.goto('/login');
  await page.locator('input[type="email"]').fill(fixture.email);
  await page.locator('input[type="password"]').fill(fixture.password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
  await waitForDashboardHydration(page);
  await page.goto('/dashboard?tab=whatsapp');
  await waitForDashboardHydration(page);
  await expect(page.getByText('Meta Messaging Channels')).toBeVisible({ timeout: 20000 });
}

test.describe('WhatsApp Embedded Signup gate by has_whatsapp', () => {
  let entitled: Fixture;
  let unentitled: Fixture;

  test.beforeAll(async () => {
    entitled = await createOwnerTenant({ hasWhatsApp: true });
    unentitled = await createOwnerTenant({ hasWhatsApp: false });
  });

  test.afterAll(async () => {
    await cleanupFixture(entitled);
    await cleanupFixture(unentitled);
  });

  test('entitled disconnected tenant sees Connect WhatsApp and not Coming soon', async ({ page }) => {
    await signInToWhatsAppTab(page, entitled);

    await expect(page.getByTestId('connect-whatsapp-button')).toBeVisible();
    await expect(page.getByRole('button', { name: /Connect WhatsApp/i })).toBeVisible();
    await expect(page.getByTestId('whatsapp-coming-soon-card')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'WhatsApp AI Channel' })).toHaveCount(0);
    await expect(page.getByText('Subscribe to WhatsApp Bolt-on')).toHaveCount(0);
  });

  test('unentitled disconnected tenant still sees Coming soon', async ({ page }) => {
    await signInToWhatsAppTab(page, unentitled);

    await expect(page.getByTestId('whatsapp-coming-soon-card')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'WhatsApp AI Channel' })).toBeVisible();
    await expect(page.getByText(META_MESSAGING_COMING_SOON_LABEL).first()).toBeVisible();
    await expect(page.getByTestId('connect-whatsapp-button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Connect WhatsApp/i })).toHaveCount(0);
  });
});
