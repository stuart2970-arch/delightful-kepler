import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createTestUser, type TestUserSession } from './test-auth-helper';
import { waitForDashboardHydration } from './helpers/wait-for-dashboard-hydration';
import {
  DESIGNMYNIGHT_FAIL_API_KEY,
  startDesignMyNightMockServer,
} from './designmynight-mock-server';
import { DESIGNMYNIGHT_CONNECTIONS_TABLE } from '../src/lib/designmynight';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

function admin(): SupabaseClient {
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function insertTenant(suffix: string) {
  const { data, error } = await admin()
    .from('tenants')
    .insert({
      company_name: `DMN Dash ${suffix}`,
      slug: `dmn-dash-${suffix}`,
      booking_mode: 'single_calendar',
      is_active: true,
      subscription_status: 'active',
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(error?.message || 'tenant insert failed');
  return data.id as string;
}

test.describe('DesignMyNight dashboard API and Integrations card', () => {
  let mock: { close: () => Promise<void> };
  let tenantId = '';
  let owner: TestUserSession;
  let member: TestUserSession;
  let outsider: TestUserSession;
  const secretAppId = `dmn-app-${Date.now()}`;
  const secretApiKey = `dmn-secret-key-${Date.now()}`;
  const venueId = 'venue-test-1';

  test.beforeAll(async () => {
    expect(serviceRoleKey, 'local service role key').not.toEqual('');
    expect(supabaseUrl).not.toContain('tkoasyjvrgaglofpzduq');
    mock = await startDesignMyNightMockServer();
    const suffix = `${Date.now()}`;
    tenantId = await insertTenant(suffix);
    owner = await createTestUser({ tenantId, role: 'owner' });
    member = await createTestUser({ tenantId, role: 'member' });
    outsider = await createTestUser({
      tenantId: '10000000-0000-0000-0000-000000000002',
      role: 'owner',
    });
  });

  test.afterAll(async () => {
    if (tenantId) {
      await admin().from(DESIGNMYNIGHT_CONNECTIONS_TABLE).delete().eq('tenant_id', tenantId);
      await admin().from('tenants').delete().eq('id', tenantId);
    }
    await owner?.cleanup();
    await member?.cleanup();
    await outsider?.cleanup();
    await mock?.close();
  });

  test('unauthenticated status, save, test, and disconnect are 401', async ({ request }) => {
    const get = await request.get(`/api/integrations/designmynight?tenantId=${tenantId}`);
    const put = await request.put('/api/integrations/designmynight', {
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    const probe = await request.post('/api/integrations/designmynight/test', {
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    const del = await request.delete(`/api/integrations/designmynight?tenantId=${tenantId}`);
    expect(get.status()).toBe(401);
    expect(put.status()).toBe(401);
    expect(probe.status()).toBe(401);
    expect(del.status()).toBe(401);
  });

  test('another salon is 403 on GET, PUT, test, and DELETE', async ({ request }) => {
    const headers = { Authorization: `Bearer ${outsider.token}` };
    const get = await request.get(`/api/integrations/designmynight?tenantId=${tenantId}`, { headers });
    const put = await request.put('/api/integrations/designmynight', {
      headers,
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    const probe = await request.post('/api/integrations/designmynight/test', {
      headers,
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    const del = await request.delete(`/api/integrations/designmynight?tenantId=${tenantId}`, { headers });
    expect(get.status()).toBe(403);
    expect(put.status()).toBe(403);
    expect(probe.status()).toBe(403);
    expect(del.status()).toBe(403);
  });

  test('a member can read status and cannot save, test, or disconnect', async ({ request }) => {
    const headers = { Authorization: `Bearer ${member.token}` };
    const get = await request.get(`/api/integrations/designmynight?tenantId=${tenantId}`, { headers });
    expect(get.status()).toBe(200);
    const body = await get.json();
    expect(body.connected).toBe(false);
    expect(body).not.toHaveProperty('appId');
    expect(body).not.toHaveProperty('apiKey');

    const put = await request.put('/api/integrations/designmynight', {
      headers,
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    const probe = await request.post('/api/integrations/designmynight/test', {
      headers,
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    const del = await request.delete(`/api/integrations/designmynight?tenantId=${tenantId}`, { headers });
    expect(put.status()).toBe(403);
    expect(probe.status()).toBe(403);
    expect(del.status()).toBe(403);
  });

  test('owner can test connection success and failure without leaking secrets', async ({ request }) => {
    const headers = { Authorization: `Bearer ${owner.token}` };
    const ok = await request.post('/api/integrations/designmynight/test', {
      headers,
      data: { tenantId, venueId, appId: secretAppId, apiKey: secretApiKey },
    });
    expect(ok.status()).toBe(200);
    const okBody = await ok.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.venueId).toBe(venueId);
    expect(JSON.stringify(okBody)).not.toContain(secretApiKey);
    expect(JSON.stringify(okBody)).not.toContain(secretAppId);

    const fail = await request.post('/api/integrations/designmynight/test', {
      headers,
      data: { tenantId, venueId, appId: secretAppId, apiKey: DESIGNMYNIGHT_FAIL_API_KEY },
    });
    expect(fail.status()).toBe(200);
    const failBody = await fail.json();
    expect(failBody.ok).toBe(false);
    expect(failBody.error).toMatch(/credentials|App ID|API key/i);
    expect(JSON.stringify(failBody)).not.toContain(DESIGNMYNIGHT_FAIL_API_KEY);
  });

  test('owner save masks credentials, sets booking_mode, and disconnect resets it', async ({ request }) => {
    const headers = { Authorization: `Bearer ${owner.token}` };
    const saved = await request.put('/api/integrations/designmynight', {
      headers,
      data: {
        tenantId,
        venueId,
        appId: secretAppId,
        apiKey: secretApiKey,
        defaultBookingType: 'table',
        enabled: true,
      },
    });
    expect(saved.status()).toBe(200);
    const savedBody = await saved.json();
    expect(savedBody.connected).toBe(true);
    expect(savedBody.hasCredentials).toBe(true);
    expect(savedBody.venueId).toBe(venueId);
    expect(savedBody.defaultBookingType).toBe('table');
    expect(savedBody.enabled).toBe(true);
    expect(savedBody.bookingMode).toBe('designmynight');
    expect(savedBody).not.toHaveProperty('appId');
    expect(savedBody).not.toHaveProperty('apiKey');
    expect(JSON.stringify(savedBody)).not.toContain(secretApiKey);
    expect(JSON.stringify(savedBody)).not.toContain(secretAppId);
    expect(JSON.stringify(savedBody)).not.toContain('app_id_enc');
    expect(JSON.stringify(savedBody)).not.toContain('api_key_enc');

    const { data: row } = await admin()
      .from(DESIGNMYNIGHT_CONNECTIONS_TABLE)
      .select('app_id_enc, api_key_enc, venue_id')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    expect(row?.venue_id).toBe(venueId);
    expect(row?.app_id_enc).toBeTruthy();
    expect(row?.api_key_enc).toBeTruthy();
    expect(row?.app_id_enc).not.toContain(secretAppId);
    expect(row?.api_key_enc).not.toContain(secretApiKey);

    const { data: tenant } = await admin()
      .from('tenants')
      .select('booking_mode')
      .eq('id', tenantId)
      .single();
    expect(tenant?.booking_mode).toBe('designmynight');

    const status = await request.get(`/api/integrations/designmynight?tenantId=${tenantId}`, { headers });
    expect(status.status()).toBe(200);
    const statusBody = await status.json();
    expect(statusBody.connected).toBe(true);
    expect(JSON.stringify(statusBody)).not.toContain(secretApiKey);

    const probed = await request.post('/api/integrations/designmynight/test', {
      headers,
      data: { tenantId, venueId },
    });
    expect(probed.status()).toBe(200);
    expect((await probed.json()).ok).toBe(true);

    const disconnected = await request.delete(`/api/integrations/designmynight?tenantId=${tenantId}`, {
      headers,
    });
    expect(disconnected.status()).toBe(200);
    const disconnectedBody = await disconnected.json();
    expect(disconnectedBody.connected).toBe(false);
    expect(disconnectedBody.hasCredentials).toBe(false);
    expect(disconnectedBody.bookingMode).toBe('single_calendar');

    const { data: after } = await admin()
      .from(DESIGNMYNIGHT_CONNECTIONS_TABLE)
      .select('tenant_id')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    expect(after).toBeNull();

    const { data: tenantAfter } = await admin()
      .from('tenants')
      .select('booking_mode')
      .eq('id', tenantId)
      .single();
    expect(tenantAfter?.booking_mode).toBe('single_calendar');
  });

  test('Integrations card renders, tests connection, saves without prefilling secrets, and disconnects', async ({ page }) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(owner.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await waitForDashboardHydration(page);

    await page.goto('/dashboard?tab=integrations');
    await waitForDashboardHydration(page);
    const card = page.getByTestId('designmynight-integration-card');
    await expect(card).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('heading', { name: 'DesignMyNight (Access Collins)' })).toBeVisible();
    await expect(page.getByTestId('designmynight-handoff-note')).toContainText('payment link');
    await expect(page.getByTestId('designmynight-connection-badge')).toHaveAttribute('data-ready', 'true', {
      timeout: 20000,
    });

    await page.getByTestId('designmynight-venue-id').fill(venueId);
    await page.getByTestId('designmynight-app-id').fill(secretAppId);
    await page.getByTestId('designmynight-api-key').fill(secretApiKey);
    await page.getByTestId('designmynight-booking-type').fill('table');
    await expect(page.getByTestId('designmynight-venue-id')).toHaveValue(venueId);
    await expect(page.getByTestId('designmynight-app-id')).toHaveValue(secretAppId);
    await expect(page.getByTestId('designmynight-api-key')).toHaveValue(secretApiKey);

    await page.getByTestId('designmynight-test-connection').click();
    await expect(page.getByTestId('designmynight-feedback')).toContainText(/successful/i, {
      timeout: 15000,
    });

    await page.getByTestId('designmynight-save').click();
    await expect(page.getByTestId('designmynight-connection-badge')).toContainText(/Connected/i, {
      timeout: 15000,
    });
    await expect(page.getByTestId('designmynight-app-id')).toHaveValue('');
    await expect(page.getByTestId('designmynight-api-key')).toHaveValue('');
    await expect(page.getByTestId('designmynight-venue-id')).toHaveValue(venueId);

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByTestId('designmynight-disconnect').click();
    await expect(page.getByTestId('designmynight-connection-badge')).toContainText(/Not connected/i, {
      timeout: 15000,
    });
  });

  test('Scheduling view lists DesignMyNight as a booking mode', async ({ page }) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(owner.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
    await waitForDashboardHydration(page);

    await page.goto('/dashboard?tab=scheduling');
    await waitForDashboardHydration(page);
    await expect(page.getByText('DesignMyNight (Access Collins)')).toBeVisible({ timeout: 20000 });
    await page.getByRole('radio', { name: /DesignMyNight/i }).check();
    await expect(page.getByTestId('designmynight-booking-mode-note')).toBeVisible();
    await expect(page.getByRole('radio', { name: /Walk-ins Only/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /External Booking Link/i })).toBeVisible();
  });
});
