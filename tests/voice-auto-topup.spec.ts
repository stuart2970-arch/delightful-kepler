import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { BATCH2_AUTO_TOPUP_LIMIT, BATCH2_AUTO_TOPUP_PAYMENT, BATCH2_AUTO_TOPUP_RECEIPT } from '../src/lib/email/system/templates/batch-2';
import { evaluateTenantVoiceMinuteGate } from '../src/lib/telephony/tenant-voice-minute-gate';
import {
  runVoiceAutoTopupIfNeeded,
  runVoiceAutoTopupWithinMs,
  setVoiceAutoTopupChargerForTests,
  VOICE_AUTO_TOPUP_GATE_TIMEOUT_MS,
} from '../src/lib/voice/voice-auto-topup';
import { createTestUser, type TestUserSession } from './test-auth-helper';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TENANT = '47500000-0000-4000-8000-000000000475';

test.describe('STYL-475 voice auto top-up', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let session: TestUserSession;
  let charges = 0;

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await admin.from('voice_auto_topup_events').delete().eq('tenant_id', TENANT);
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    const { error: tenantError } = await admin.from('tenants').upsert({
      id: TENANT,
      tenant_id: TENANT,
      company_name: 'STYL-475 Voice',
      slug: 'styl-475-voice',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
      stripe_customer_id: 'cus_test_voice_auto_topup',
      voice_auto_topup: false,
    });
    expect(tenantError).toBeNull();
    session = await createTestUser({ tenantId: TENANT, role: 'owner' });
  });

  test.afterAll(async () => {
    setVoiceAutoTopupChargerForTests(null);
    if (admin) {
      await admin.from('voice_auto_topup_events').delete().eq('tenant_id', TENANT);
      await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
      await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
      await admin.from('profiles').delete().eq('tenant_id', TENANT);
      await admin.from('tenants').delete().eq('id', TENANT);
    }
    if (session) await session.cleanup();
  });

  async function seedVoiceMinutes(allocated: number, consumed: number) {
    await admin.from('voice_auto_topup_events').delete().eq('tenant_id', TENANT);
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const rows = [];
    if (allocated > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: 'voice_minutes',
        quantity: allocated,
        usage_type: 'allocation',
        sector_tag: `one_off:styl475-seed-${Date.now()}:voice_minutes`,
        expires_at: expires.toISOString(),
        billing_period_start: now.toISOString(),
        recorded_at: now.toISOString(),
      });
    }
    if (consumed > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: 'voice_minutes',
        quantity: consumed,
        usage_type: 'consumption',
        sector_tag: 'styl475-consumption',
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

  test('the owner opts into a catalogue voice pack with a monthly cap', async ({ request }) => {
    const missing = await request.patch('/api/tenants/settings', {
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      data: { voice_auto_topup: true, voice_auto_topup_threshold: 10 },
    });
    expect(missing.status()).toBe(400);

    const saved = await request.patch('/api/tenants/settings', {
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
      data: {
        voice_auto_topup: true,
        voice_auto_topup_threshold: 10,
        voice_auto_topup_amount: 30,
        voice_auto_topup_monthly_cap_pence: 2998,
      },
    });
    expect(saved.status()).toBe(200);
    const body = await saved.json();
    expect(body.tenant.voice_auto_topup).toBe(true);
    expect(body.tenant.voice_auto_topup_amount).toBe(30);
    expect(body.tenant.voice_auto_topup_monthly_cap_pence).toBe(2998);
  });

  test('when auto top-up is off nothing is charged', async () => {
    await seedVoiceMinutes(30, 31);
    await admin.from('tenants').update({ voice_auto_topup: false }).eq('id', TENANT);
    const result = await runVoiceAutoTopupIfNeeded(TENANT, admin);
    expect(result).toEqual({ bought: false, reason: 'off' });
  });

  test('one crossing buys one voice pack and the monthly cap stops the next buy', async () => {
    await seedVoiceMinutes(30, 31);
    charges = 0;
    setVoiceAutoTopupChargerForTests(async () => {
      charges += 1;
      return { ok: true, paymentIntentId: `pi_test_voice_${charges}` };
    });
    await admin.from('tenants').update({
      voice_auto_topup: true,
      voice_auto_topup_threshold: 10,
      voice_auto_topup_amount: 30,
      voice_auto_topup_monthly_cap_pence: 1499,
      stripe_customer_id: 'cus_test_voice_auto_topup',
    }).eq('id', TENANT);

    const first = await runVoiceAutoTopupIfNeeded(TENANT, admin);
    expect(first).toEqual({ bought: true, reason: 'bought' });
    const second = await runVoiceAutoTopupIfNeeded(TENANT, admin);
    expect(second.reason).toBe('above_threshold');
    expect(charges).toBe(1);
    expect(await emailCount(BATCH2_AUTO_TOPUP_RECEIPT)).toBe(1);

    const { error: usedError } = await admin.from('usage_ledger').insert({
      tenant_id: TENANT,
      feature_id: 'voice_minutes',
      quantity: 30,
      usage_type: 'consumption',
      sector_tag: 'styl475-second-crossing',
      recorded_at: new Date().toISOString(),
    });
    expect(usedError).toBeNull();
    const capped = await runVoiceAutoTopupIfNeeded(TENANT, admin);
    expect(capped).toEqual({ bought: false, reason: 'capped' });
    expect(charges).toBe(1);
    expect(await emailCount(BATCH2_AUTO_TOPUP_LIMIT)).toBe(1);
  });

  test('a slow charger times out within the voice gate budget', async () => {
    await seedVoiceMinutes(30, 31);
    setVoiceAutoTopupChargerForTests(
      () => new Promise((resolve) => {
        setTimeout(() => resolve({ ok: true, paymentIntentId: 'pi_late' }), VOICE_AUTO_TOPUP_GATE_TIMEOUT_MS + 500);
      }),
    );
    await admin.from('tenants').update({
      voice_auto_topup: true,
      voice_auto_topup_threshold: 10,
      voice_auto_topup_amount: 30,
      voice_auto_topup_monthly_cap_pence: 4497,
    }).eq('id', TENANT);
    const timed = await runVoiceAutoTopupWithinMs(TENANT, admin, VOICE_AUTO_TOPUP_GATE_TIMEOUT_MS);
    expect(timed.reason).toBe('timeout');
  });

  test('a failed charge turns voice auto top-up off', async () => {
    await seedVoiceMinutes(30, 30);
    setVoiceAutoTopupChargerForTests(async () => ({ ok: false, reason: 'payment_failed', message: 'Card declined' }));
    await admin.from('tenants').update({
      voice_auto_topup: true,
      voice_auto_topup_threshold: 10,
      voice_auto_topup_amount: 30,
      voice_auto_topup_monthly_cap_pence: 11997,
    }).eq('id', TENANT);

    const failed = await runVoiceAutoTopupIfNeeded(TENANT, admin);
    expect(failed.reason).toBe('payment_failed');
    const { data: tenant } = await admin.from('tenants').select('voice_auto_topup').eq('id', TENANT).single();
    expect(tenant?.voice_auto_topup).toBe(false);
    expect(await emailCount(BATCH2_AUTO_TOPUP_PAYMENT)).toBeGreaterThan(0);
  });

  test('the minute gate tries auto top-up when allowance would block', async () => {
    await seedVoiceMinutes(10, 10);
    setVoiceAutoTopupChargerForTests(async () => ({ ok: true, paymentIntentId: 'pi_gate_voice' }));
    await admin.from('tenants').update({
      voice_auto_topup: true,
      voice_auto_topup_threshold: 10,
      voice_auto_topup_amount: 30,
      voice_auto_topup_monthly_cap_pence: 3999,
    }).eq('id', TENANT);

    const gate = await evaluateTenantVoiceMinuteGate(admin, TENANT);
    expect(gate.decision.blockedForAllowance).toBe(false);
    expect(gate.decision.allowed).toBe(true);
  });
});