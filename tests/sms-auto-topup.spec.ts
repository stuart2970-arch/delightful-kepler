import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { BATCH2_AUTO_TOPUP_LIMIT, BATCH2_AUTO_TOPUP_PAYMENT, BATCH2_AUTO_TOPUP_RECEIPT } from '../src/lib/email/system/templates/batch-2';
import { evaluateSmsReminderAllowance } from '../src/lib/sms/sms-runout';
import { runSmsAutoTopupIfNeeded, setSmsAutoTopupChargerForTests } from '../src/lib/sms/sms-auto-topup';
import { createTestUser, type TestUserSession } from './test-auth-helper';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TENANT = '46900000-0000-4000-8000-000000000469';

test.describe('STYL-469 SMS auto top-up', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let session: TestUserSession;
  let charges = 0;

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await admin.from('sms_auto_topup_events').delete().eq('tenant_id', TENANT);
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    const { error: tenantError } = await admin.from('tenants').upsert({
      id: TENANT,
      tenant_id: TENANT,
      company_name: 'STYL-469 Texts',
      slug: 'styl-469-texts',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
      stripe_customer_id: 'cus_test_sms_auto_topup',
      sms_auto_topup: false,
    });
    expect(tenantError).toBeNull();
    session = await createTestUser({ tenantId: TENANT, role: 'owner' });
  });

  test.afterAll(async () => {
    setSmsAutoTopupChargerForTests(null);
    if (admin) {
      await admin.from('sms_auto_topup_events').delete().eq('tenant_id', TENANT);
      await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
      await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
      await admin.from('profiles').delete().eq('tenant_id', TENANT);
      await admin.from('tenants').delete().eq('id', TENANT);
    }
    if (session) await session.cleanup();
  });

  async function seedSms(allocated: number, consumed: number) {
    await admin.from('sms_auto_topup_events').delete().eq('tenant_id', TENANT);
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const rows = [];
    if (allocated > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: 'sms_messages',
        quantity: allocated,
        usage_type: 'allocation',
        sector_tag: `one_off:styl469-seed-${Date.now()}:sms_messages`,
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
        sector_tag: 'styl469-consumption',
        recorded_at: now.toISOString(),
      });
    }
    if (rows.length > 0) {
      const { error } = await admin.from('usage_ledger').insert(rows);
      expect(error).toBeNull();
    }
  }

  async function emailCount(templateKey: string) {
    const { data, error } = await admin
      .from('system_email_log')
      .select('id')
      .eq('tenant_id', TENANT)
      .eq('template_key', templateKey);
    expect(error).toBeNull();
    return (data || []).length;
  }

  test('the owner opts into a catalogue pack and checkout stays a one-off payment', async ({ request }) => {
    const missing = await request.patch('/api/tenants/settings', {
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      data: { sms_auto_topup: true, sms_auto_topup_threshold: 20 },
    });
    expect(missing.status()).toBe(400);

    const saved = await request.patch('/api/tenants/settings', {
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      data: {
        sms_auto_topup: true,
        sms_auto_topup_threshold: 20,
        sms_auto_topup_pack_sms: 100,
        sms_auto_topup_monthly_cap_pence: 1198,
        sms_auto_topup_price_pence: 1,
      },
    });
    expect(saved.status()).toBe(200);
    const body = await saved.json();
    expect(body.tenant.sms_auto_topup).toBe(true);
    expect(body.tenant.sms_auto_topup_pack_sms).toBe(100);
    expect(body.tenant.sms_auto_topup_threshold).toBe(20);
    expect(body.tenant.sms_auto_topup_monthly_cap_pence).toBe(1198);

    const checkoutRes = await request.post('/api/billing/checkout', {
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      data: {
        addonCatalogId: 'sms_pack_100',
        customPricePence: 599,
        customSms: 100,
        autoTopup: true,
        autoTopupThreshold: 20,
        autoTopupMonthlyCapPence: 1198,
      },
    });
    expect(checkoutRes.status()).toBe(200);
    const checkout = await checkoutRes.json();
    expect(checkout.mode).toBe('payment');
    expect(checkout.subscription_data).toBeUndefined();
    expect(checkout.payment_intent_data?.setup_future_usage).toBe('off_session');
    expect(checkout.metadata?.auto_topup).toBe('true');
    expect(checkout.metadata?.auto_topup_monthly_cap_pence).toBe('1198');
    expect(JSON.stringify(checkout).toLowerCase()).not.toContain('subscription');
  });

  test('one crossing buys one pack, and the monthly cap stops the next buy', async () => {
    await seedSms(100, 90);
    charges = 0;
    setSmsAutoTopupChargerForTests(async () => {
      charges += 1;
      return { ok: true, paymentIntentId: `pi_test_sms_${charges}` };
    });
    await admin.from('tenants').update({
      sms_auto_topup: true,
      sms_auto_topup_threshold: 20,
      sms_auto_topup_pack_sms: 100,
      sms_auto_topup_monthly_cap_pence: 599,
      stripe_customer_id: 'cus_test_sms_auto_topup',
    }).eq('id', TENANT);

    const first = await runSmsAutoTopupIfNeeded(TENANT, admin);
    expect(first).toEqual({ bought: true, reason: 'bought' });
    const second = await runSmsAutoTopupIfNeeded(TENANT, admin);
    expect(second.reason).toBe('above_threshold');
    expect(charges).toBe(1);
    expect(await emailCount(BATCH2_AUTO_TOPUP_RECEIPT)).toBe(1);

    const { error: usedError } = await admin.from('usage_ledger').insert({
      tenant_id: TENANT,
      feature_id: 'sms_messages',
      quantity: 100,
      usage_type: 'consumption',
      sector_tag: 'styl469-second-crossing',
      recorded_at: new Date().toISOString(),
    });
    expect(usedError).toBeNull();
    const capped = await runSmsAutoTopupIfNeeded(TENANT, admin);
    expect(capped).toEqual({ bought: false, reason: 'capped' });
    expect(charges).toBe(1);
    expect(await emailCount(BATCH2_AUTO_TOPUP_LIMIT)).toBe(1);
    const { data: stillOn } = await admin.from('tenants').select('sms_auto_topup').eq('id', TENANT).single();
    expect(stillOn?.sms_auto_topup).toBe(true);
  });

  test('a failed charge turns auto top-up off and the reminder stays paused', async () => {
    await seedSms(100, 100);
    setSmsAutoTopupChargerForTests(async () => ({ ok: false, reason: 'payment_failed', message: 'Card declined' }));
    await admin.from('tenants').update({
      sms_auto_topup: true,
      sms_auto_topup_threshold: 20,
      sms_auto_topup_pack_sms: 100,
      sms_auto_topup_monthly_cap_pence: 4497,
      stripe_customer_id: 'cus_test_sms_auto_topup',
    }).eq('id', TENANT);

    const failed = await runSmsAutoTopupIfNeeded(TENANT, admin);
    expect(failed.reason).toBe('payment_failed');
    const { data: tenant } = await admin.from('tenants').select('sms_auto_topup').eq('id', TENANT).single();
    expect(tenant?.sms_auto_topup).toBe(false);
    expect(await emailCount(BATCH2_AUTO_TOPUP_PAYMENT)).toBe(1);

    const decision = await evaluateSmsReminderAllowance(TENANT, 1, admin);
    expect(decision.allowed).toBe(false);
    expect(decision.skipReason).toBe('no texts left');
    const again = await evaluateSmsReminderAllowance(TENANT, 1, admin);
    expect(again.skipReason).toBe('no texts left');
    const { count } = await admin
      .from('system_email_log')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', TENANT)
      .eq('template_key', 'system.batch2.sms-allowance-runout');
    expect(count).toBe(1);
  });
});
