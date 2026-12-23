import { test, expect } from '@playwright/test';
import { waitForDashboardHydration } from './helpers/wait-for-dashboard-hydration';
import crypto from 'crypto';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAdmin = serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
const secret = process.env.META_APP_SECRET || 'test_meta_app_secret_123';

function sign(rawBody: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

function templateStatusPayload(wabaId: string, templateName: string, event: string): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: 'message_template_status_update',
            value: {
              event,
              message_template_id: 123456,
              message_template_name: templateName,
              message_template_language: 'en_GB',
              reason: event === 'REJECTED' ? 'INVALID_FORMAT' : 'NONE',
            },
          },
        ],
      },
    ],
  });
}

test.describe('WA-8 WhatsApp template status webhook and dashboard', () => {
  const timestamp = Date.now();
  const ownerEmail = `test+wa8.owner.${timestamp}@styleflo.ai`;
  const ownerWabaId = `waba_wa8_owner_${timestamp}`;
  const otherWabaId = `waba_wa8_other_${timestamp}`;
  let ownerUserId: string | null = null;
  let ownerTenantId: string | null = null;
  let otherTenantId: string | null = null;

  test.beforeAll(async () => {
    if (!supabaseAdmin) return;

    const { data: ownerTenant } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA-8 Owner Salon ${timestamp}`,
        domain: `wa8owner${timestamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        has_whatsapp: true,
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    ownerTenantId = ownerTenant?.id ?? null;

    const { data: otherTenant } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA-8 Other Salon ${timestamp}`,
        domain: `wa8other${timestamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        has_whatsapp: true,
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    otherTenantId = otherTenant?.id ?? null;

    if (ownerTenantId) {
      await supabaseAdmin.from('whatsapp_accounts').insert({
        tenant_id: ownerTenantId,
        waba_id: ownerWabaId,
        phone_number_id: `phone_wa8_owner_${timestamp}`,
        display_phone: '+447700900001',
        display_name: `WA-8 Owner Salon ${timestamp}`,
        mode: 'cloud',
        status: 'connected',
        card_missing: false,
        payment_status: 'ok',
        starter_template_statuses: {
          appointment_reminder: 'PENDING',
          booking_link: 'PENDING',
          missed_call_followup: 'PENDING',
        },
      });
    }

    if (otherTenantId) {
      await supabaseAdmin.from('whatsapp_accounts').insert({
        tenant_id: otherTenantId,
        waba_id: otherWabaId,
        phone_number_id: `phone_wa8_other_${timestamp}`,
        display_phone: '+447700900002',
        display_name: `WA-8 Other Salon ${timestamp}`,
        mode: 'cloud',
        status: 'connected',
        card_missing: false,
        payment_status: 'ok',
        starter_template_statuses: {
          appointment_reminder: 'PENDING',
          booking_link: 'PENDING',
          missed_call_followup: 'PENDING',
        },
      });
    }

    const { data: ownerUser } = await supabaseAdmin.auth.admin.createUser({
      email: ownerEmail,
      password: 'password123',
      email_confirm: true,
      user_metadata: { full_name: 'WA-8 Salon Owner' },
    });
    if (ownerUser?.user) {
      ownerUserId = ownerUser.user.id;
      if (ownerTenantId) {
        await supabaseAdmin.from('profiles').upsert({
          id: ownerUserId,
          role: 'owner',
          tenant_id: ownerTenantId,
        });
      }
    }
  });

  test.afterAll(async () => {
    if (!supabaseAdmin) return;
    try {
      if (ownerUserId) await supabaseAdmin.auth.admin.deleteUser(ownerUserId);
    } catch {}
    try {
      if (ownerTenantId) {
        await supabaseAdmin.from('whatsapp_accounts').delete().eq('tenant_id', ownerTenantId);
        await supabaseAdmin.from('tenants').delete().eq('id', ownerTenantId);
      }
      if (otherTenantId) {
        await supabaseAdmin.from('whatsapp_accounts').delete().eq('tenant_id', otherTenantId);
        await supabaseAdmin.from('tenants').delete().eq('id', otherTenantId);
      }
    } catch {}
  });

  async function readStatuses(tenantId: string) {
    const { data } = await supabaseAdmin!
      .from('whatsapp_accounts')
      .select('starter_template_statuses')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    return (data?.starter_template_statuses || {}) as Record<string, string>;
  }

  test('rejects a template status webhook with an invalid signature and leaves stored statuses unchanged', async ({ request }) => {
    if (!supabaseAdmin || !ownerTenantId) return;
    const payload = templateStatusPayload(ownerWabaId, 'booking_link', 'APPROVED');
    const res = await request.post('/api/webhooks/meta', {
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      },
      data: payload,
    });
    expect(res.status()).toBe(401);
    expect(await readStatuses(ownerTenantId)).toMatchObject({ booking_link: 'PENDING' });
  });

  test('syncs approved, rejected, paused and pending statuses for the owning business only', async ({ request }) => {
    if (!supabaseAdmin || !ownerTenantId || !otherTenantId) return;

    const cases: Array<{ name: string; event: string }> = [
      { name: 'booking_link', event: 'APPROVED' },
      { name: 'missed_call_followup', event: 'REJECTED' },
      { name: 'appointment_reminder', event: 'PAUSED' },
    ];

    for (const item of cases) {
      const payload = templateStatusPayload(ownerWabaId, item.name, item.event);
      const res = await request.post('/api/webhooks/meta', {
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': sign(payload),
        },
        data: payload,
      });
      expect(res.status()).toBe(200);
    }

    const pendingPayload = templateStatusPayload(ownerWabaId, 'booking_link', 'PENDING');
    const pendingRes = await request.post('/api/webhooks/meta', {
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': sign(pendingPayload),
      },
      data: pendingPayload,
    });
    expect(pendingRes.status()).toBe(200);

    expect(await readStatuses(ownerTenantId)).toEqual({
      appointment_reminder: 'PAUSED',
      booking_link: 'PENDING',
      missed_call_followup: 'REJECTED',
    });
    expect(await readStatuses(otherTenantId)).toEqual({
      appointment_reminder: 'PENDING',
      booking_link: 'PENDING',
      missed_call_followup: 'PENDING',
    });
  });

  test('ignores a template status webhook for an unknown WABA', async ({ request }) => {
    if (!supabaseAdmin || !ownerTenantId || !otherTenantId) return;
    const beforeOwner = await readStatuses(ownerTenantId);
    const beforeOther = await readStatuses(otherTenantId);
    const payload = templateStatusPayload(`waba_unknown_${timestamp}`, 'booking_link', 'APPROVED');
    const res = await request.post('/api/webhooks/meta', {
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': sign(payload),
      },
      data: payload,
    });
    expect(res.status()).toBe(200);
    expect(await readStatuses(ownerTenantId)).toEqual(beforeOwner);
    expect(await readStatuses(otherTenantId)).toEqual(beforeOther);
  });

  test('dashboard shows the stored Meta template statuses', async ({ page, request }) => {
    if (!supabaseAdmin || !ownerTenantId) return;

    const dashboardCases: Array<{ name: string; event: string }> = [
      { name: 'booking_link', event: 'APPROVED' },
      { name: 'missed_call_followup', event: 'REJECTED' },
      { name: 'appointment_reminder', event: 'PAUSED' },
    ];
    for (const item of dashboardCases) {
      const payload = templateStatusPayload(ownerWabaId, item.name, item.event);
      const res = await request.post('/api/webhooks/meta', {
        headers: {
          'Content-Type': 'application/json',
          'x-hub-signature-256': sign(payload),
        },
        data: payload,
      });
      expect(res.status()).toBe(200);
    }

    await page.goto('/login');
    await page.locator('input[type="email"]').fill(ownerEmail);
    await page.locator('input[type="password"]').fill('password123');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 15000 });
    await waitForDashboardHydration(page);

    const whatsappNav = page.locator('button', { hasText: /WhatsApp & Meta/i });
    await expect(whatsappNav).toBeVisible();
    await whatsappNav.click();

    await expect(page.getByText('Starter Templates (en_GB)')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('starter-template-status-booking_link')).toHaveText('APPROVED');
    await expect(page.getByTestId('starter-template-status-missed_call_followup')).toHaveText('REJECTED');
    await expect(page.getByTestId('starter-template-status-appointment_reminder')).toHaveText('PAUSED');
  });
});
