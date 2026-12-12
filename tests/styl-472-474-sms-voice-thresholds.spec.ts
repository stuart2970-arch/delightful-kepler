import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  BATCH2_SMS_ALLOWANCE_WARNING,
  BATCH2_SMS_ALLOWANCE_RUNOUT,
  BATCH2_SMS_NO_ALLOWANCE,
  BATCH2_VOICE_MINUTES_WARNING,
  BATCH2_VOICE_MINUTES_RUNOUT,
} from '../src/lib/email/system/templates/batch-2';
import { loadTenantVoiceGateAllowance, SMS_USAGE_FEATURE_ID, VOICE_USAGE_FEATURE_ID } from '../src/lib/entitlements';
import { recordOutboundSmsUsage } from '../src/lib/sms/sms-allowance';
import { SMS_RUNOUT_FINAL_REPLY_METER_LABEL } from '../src/lib/sms/sms-runout';
import { handleInboundTwilioSms } from '../src/lib/twilio-sms/handle-inbound-sms';
import { notifyUsageThreshold } from '../src/lib/usage-threshold-notify';
import { createTestUser, type TestUserSession } from './test-auth-helper';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const TENANT = '47200000-0000-4000-8000-000000000472';
const CHATBOT = 'e4720000-0000-4000-8000-000000000472';
const BUSINESS_NUMBER = '+447472000001';
const CUSTOMER_A = '+447472000101';
const CUSTOMER_B = '+447472000102';

test.describe('STYL-472 STYL-473 STYL-474 thresholds and SMS reply block', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let session: TestUserSession;

  test.beforeAll(async () => {
    process.env.SMS_REPLY_BLOCK_ENABLED = 'true';
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { error: tenantError } = await admin.from('tenants').upsert({
      id: TENANT,
      tenant_id: TENANT,
      company_name: 'STYL-472 Thresholds',
      slug: 'styl-472-thresholds',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
      twilio_mobile_number: BUSINESS_NUMBER,
      trading_address_phone: '01632 960472',
    });
    expect(tenantError).toBeNull();

    const { error: botError } = await admin.from('chatbots').upsert({
      id: CHATBOT,
      tenant_id: TENANT,
      name: 'STYL-472 Bot',
      primary_color: '#260475',
      configuration_json: { businessName: 'STYL-472 Thresholds', timezone: 'Europe/London' },
    });
    expect(botError).toBeNull();

    session = await createTestUser({ tenantId: TENANT, role: 'owner' });
  });

  test.afterAll(async () => {
    if (admin) {
      await admin.from('sms_runout_final_replies').delete().eq('tenant_id', TENANT);
      await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
      await admin.from('messages').delete().eq('tenant_id', TENANT);
      await admin.from('conversations').delete().eq('tenant_id', TENANT);
      await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
      await admin.from('profiles').delete().eq('tenant_id', TENANT);
      await admin.from('chatbots').delete().eq('id', CHATBOT);
      await admin.from('tenants').delete().eq('id', TENANT);
    }
    if (session) await session.cleanup();
  });

  async function resetMetering() {
    await admin.from('system_email_log').delete().eq('tenant_id', TENANT);
    await admin.from('sms_runout_final_replies').delete().eq('tenant_id', TENANT);
    await admin.from('messages').delete().eq('tenant_id', TENANT);
    await admin.from('conversations').delete().eq('tenant_id', TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT);
  }

  async function seedSms(allocated: number, consumed: number) {
    await resetMetering();
    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const rows: Record<string, unknown>[] = [];
    if (allocated > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: SMS_USAGE_FEATURE_ID,
        quantity: allocated,
        usage_type: 'allocation',
        sector_tag: `one_off:styl472:${Date.now()}:sms_messages`,
        expires_at: expires.toISOString(),
        billing_period_start: now.toISOString(),
        recorded_at: now.toISOString(),
      });
    }
    if (consumed > 0) {
      rows.push({
        tenant_id: TENANT,
        feature_id: SMS_USAGE_FEATURE_ID,
        quantity: consumed,
        usage_type: 'consumption',
        sector_tag: 'styl472-consumption',
        recorded_at: now.toISOString(),
      });
    }
    if (rows.length) {
      const { error } = await admin.from('usage_ledger').insert(rows);
      expect(error).toBeNull();
    }
  }

  async function seedVoice(allocated: number, consumed: number) {
    await admin.from('usage_ledger').delete().eq('tenant_id', TENANT).eq('feature_id', VOICE_USAGE_FEATURE_ID);
    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    if (allocated > 0) {
      const { error } = await admin.from('usage_ledger').insert({
        tenant_id: TENANT,
        feature_id: VOICE_USAGE_FEATURE_ID,
        quantity: allocated,
        usage_type: 'allocation',
        sector_tag: `one_off:styl474:${Date.now()}:voice_minutes`,
        expires_at: expires.toISOString(),
        billing_period_start: now.toISOString(),
        recorded_at: now.toISOString(),
      });
      expect(error).toBeNull();
    }
    if (consumed > 0) {
      const { error } = await admin.from('usage_ledger').insert({
        tenant_id: TENANT,
        feature_id: VOICE_USAGE_FEATURE_ID,
        quantity: consumed,
        usage_type: 'consumption',
        sector_tag: 'styl474-voice-consumption',
        recorded_at: now.toISOString(),
      });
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

  test('STYL-472 blocks AI replies at zero texts and sends one final text per customer', async () => {
    await seedSms(10, 10);

    const first = await handleInboundTwilioSms(
      admin,
      { from: CUSTOMER_A, to: BUSINESS_NUMBER, body: 'Hello there' },
      { mockModelReply: 'AI reply that must not run' },
    );
    expect(first.kind).toBe('twiml');
    if (first.kind === 'twiml') {
      expect(first.message).toContain("can't reply by text right now");
      expect(first.message).toContain('01632 960472');
      expect(first.message).not.toContain('AI reply that must not run');
    }

    const second = await handleInboundTwilioSms(
      admin,
      { from: CUSTOMER_A, to: BUSINESS_NUMBER, body: 'Follow up' },
      { mockModelReply: 'AI reply that must not run' },
    );
    expect(second.kind).toBe('twiml');
    if (second.kind === 'twiml') {
      expect(second.message).toBe('');
    }

    const third = await handleInboundTwilioSms(
      admin,
      { from: CUSTOMER_B, to: BUSINESS_NUMBER, body: 'Different customer' },
      { mockModelReply: 'AI reply that must not run' },
    );
    expect(third.kind).toBe('twiml');
    if (third.kind === 'twiml') {
      expect(third.message).toContain('Please call us');
    }

    const { data: finals } = await admin
      .from('sms_runout_final_replies')
      .select('customer_phone_e164')
      .eq('tenant_id', TENANT);
    expect(finals?.length).toBe(2);

    const { data: flagged } = await admin
      .from('conversations')
      .select('configuration_json')
      .eq('tenant_id', TENANT)
      .limit(1)
      .maybeSingle();
    expect((flagged?.configuration_json as { sms_reply_blocked_runout?: boolean })?.sms_reply_blocked_runout).toBe(true);

    expect(await emailCount(BATCH2_SMS_ALLOWANCE_RUNOUT)).toBe(1);
  });

  test('STYL-472 tops up unblocks AI replies and starts a new run-out period', async () => {
    await seedSms(10, 10);
    await handleInboundTwilioSms(admin, { from: CUSTOMER_A, to: BUSINESS_NUMBER, body: 'Blocked' });

    const now = new Date();
    const expires = new Date(now);
    expires.setMonth(expires.getMonth() + 2);
    const { error: grantError } = await admin.from('usage_ledger').insert({
      tenant_id: TENANT,
      feature_id: SMS_USAGE_FEATURE_ID,
      quantity: 50,
      usage_type: 'allocation',
      sector_tag: `one_off:styl472-topup:${Date.now()}:sms_messages`,
      expires_at: expires.toISOString(),
      billing_period_start: now.toISOString(),
      recorded_at: now.toISOString(),
    });
    expect(grantError).toBeNull();

    const allowed = await handleInboundTwilioSms(
      admin,
      { from: CUSTOMER_A, to: BUSINESS_NUMBER, body: 'After top-up' },
      { mockModelReply: 'Thanks, we are back online.' },
    );
    expect(allowed.kind).toBe('twiml');
    if (allowed.kind === 'twiml') {
      expect(allowed.message).toContain('Thanks, we are back online');
    }
  });

  test('STYL-473 sends one 80% warning email per period', async () => {
    await seedSms(100, 79);
    await recordOutboundSmsUsage(admin, TENANT, 1, 'Threshold nudge', 'one more');
    expect(await emailCount(BATCH2_SMS_ALLOWANCE_WARNING)).toBe(1);
    await recordOutboundSmsUsage(admin, TENANT, 1, 'Still warning band', 'second');
    expect(await emailCount(BATCH2_SMS_ALLOWANCE_WARNING)).toBe(1);
  });

  test('STYL-473 at 100% sends run-out email only, not a second warning', async () => {
    await seedSms(10, 9);
    await recordOutboundSmsUsage(admin, TENANT, 1, SMS_RUNOUT_FINAL_REPLY_METER_LABEL, 'final');
    expect(await emailCount(BATCH2_SMS_ALLOWANCE_WARNING)).toBe(0);
    expect(await emailCount(BATCH2_SMS_ALLOWANCE_RUNOUT)).toBe(1);
  });

  test('STYL-472 no allowance sends account email and skips final text without a business phone', async () => {
    await resetMetering();
    await admin.from('tenants').update({ trading_address_phone: null, rwg_phone: null }).eq('id', TENANT);

    const outcome = await handleInboundTwilioSms(admin, {
      from: CUSTOMER_A,
      to: BUSINESS_NUMBER,
      body: 'No texts on account',
    });
    expect(outcome.kind).toBe('twiml');
    if (outcome.kind === 'twiml') {
      expect(outcome.message).toBe('');
    }
    expect(await emailCount(BATCH2_SMS_NO_ALLOWANCE)).toBe(1);

    await admin
      .from('tenants')
      .update({ trading_address_phone: '01632 960472', rwg_phone: null })
      .eq('id', TENANT);
  });

  test('STYL-474 voice warns once at 80% and once at 100%', async () => {
    await seedVoice(100, 0);
    const gate = await loadTenantVoiceGateAllowance(TENANT, admin);
    expect(gate.ok).toBe(true);
    if (!gate.ok || gate.snapshot.allowanceMinutes == null) return;
    const allocated = gate.snapshot.allowanceMinutes;
    const warnConsumed = Math.ceil(allocated * 0.8);
    await seedVoice(100, warnConsumed);

    await notifyUsageThreshold(TENANT, VOICE_USAGE_FEATURE_ID, admin);
    expect(await emailCount(BATCH2_VOICE_MINUTES_WARNING)).toBe(1);
    await notifyUsageThreshold(TENANT, VOICE_USAGE_FEATURE_ID, admin);
    expect(await emailCount(BATCH2_VOICE_MINUTES_WARNING)).toBe(1);

    await seedVoice(100, allocated);
    await notifyUsageThreshold(TENANT, VOICE_USAGE_FEATURE_ID, admin);
    expect(await emailCount(BATCH2_VOICE_MINUTES_RUNOUT)).toBe(1);
    expect(await emailCount(BATCH2_VOICE_MINUTES_WARNING)).toBe(1);
  });
});