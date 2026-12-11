import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  checkSmsAllowance,
  loadTenantSmsAllowance,
  recordOutboundSmsUsage,
} from '../src/lib/sms/sms-allowance';
import { sendDirectTwilioSms } from '../src/lib/twilio-sms';
import { SMS_USAGE_FEATURE_ID } from '../src/lib/entitlements';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

/** Globex test tenant from local seed fixtures. */
const METER_TENANT = '10000000-0000-0000-0000-000000000002';

test.describe('STYL-463 SMS metering', () => {
  let admin: SupabaseClient;

  test.beforeAll(async () => {
    if (!serviceKey) {
      test.skip();
    }
    admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  });

  test.afterAll(async () => {
    if (!admin) return;
    await admin.from('tenant_active_addons').delete().eq('tenant_id', METER_TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', METER_TENANT);
    await admin.from('usage_logs').delete().eq('tenant_id', METER_TENANT);
  });

  test.beforeEach(async () => {
    await admin.from('usage_logs').delete().eq('tenant_id', METER_TENANT);
    await admin.from('usage_ledger').delete().eq('tenant_id', METER_TENANT);
    await admin.from('tenant_active_addons').delete().eq('tenant_id', METER_TENANT);

    const monthEnd = new Date();
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    monthEnd.setUTCHours(23, 59, 59, 999);
    const now = new Date().toISOString();

    await admin.from('usage_ledger').insert({
      tenant_id: METER_TENANT,
      feature_id: SMS_USAGE_FEATURE_ID,
      quantity: 100,
      usage_type: 'allocation',
      sector_tag: 'invoice_addon:in_styl463:mobile_addon:sms_messages',
      billing_period_start: now,
      expires_at: monthEnd.toISOString(),
      recorded_at: now,
    });

    await admin.from('tenant_active_addons').insert({
      tenant_id: METER_TENANT,
      addon_catalog_id: 'mobile_addon',
      is_active: true,
      activated_at: now,
    });
  });

  test('checkSmsAllowance blocks proactive send when two segments exceed remaining', async () => {
    const now = new Date().toISOString();
    await admin.from('usage_ledger').insert({
      tenant_id: METER_TENANT,
      feature_id: SMS_USAGE_FEATURE_ID,
      quantity: 99,
      usage_type: 'consumption',
      sector_tag: 'sms_outbound',
      recorded_at: now,
    });

    const check = await checkSmsAllowance(METER_TENANT, 2, admin);
    expect(check.allowed).toBe(false);
    expect(check.gateReason).toBe('insufficient_for_request');
    expect(check.reason).toContain('2 segments');
  });

  test('recordOutboundSmsUsage increments ledger consumption', async () => {
    const logged = await recordOutboundSmsUsage(admin, METER_TENANT, 2, 'Test reminder', 'aa'.repeat(90));
    expect(logged).toBe(true);

    const snapshot = await loadTenantSmsAllowance(METER_TENANT, admin);
    expect(snapshot.ok).toBe(true);
    if (snapshot.ok) {
      expect(snapshot.balance.consumed).toBe(2);
      expect(snapshot.balance.remaining).toBe(98);
    }
  });

  test('sendDirectTwilioSms meters segments with mocked Twilio (no live send)', async () => {
    const calls: { segments: number }[] = [];
    const result = await sendDirectTwilioSms(
      {
        from: '+447700900000',
        to: '+447911123456',
        body: 'a'.repeat(161),
      },
      { tenantId: METER_TENANT, description: 'Playwright SMS metering', enforceAllowance: true },
      {
        adminClient: admin,
        createMessage: async () => {
          calls.push({ segments: 2 });
          return { sid: 'SM_mock_styl_463', numSegments: 2 };
        },
        recordUsage: async (client, tenantId, segments) => {
          calls.push({ segments });
          return recordOutboundSmsUsage(client, tenantId, segments, 'mock');
        },
      },
    );

    expect(result.success).toBe(true);
    expect(result.segments).toBe(2);
    expect(calls.length).toBeGreaterThanOrEqual(2);

    const snapshot = await loadTenantSmsAllowance(METER_TENANT, admin);
    expect(snapshot.ok).toBe(true);
    if (snapshot.ok) {
      expect(snapshot.balance.consumed).toBe(2);
    }
  });

  test('sendDirectTwilioSms does not call Twilio when allowance blocks', async () => {
    const now = new Date().toISOString();
    await admin.from('usage_ledger').insert({
      tenant_id: METER_TENANT,
      feature_id: SMS_USAGE_FEATURE_ID,
      quantity: 100,
      usage_type: 'consumption',
      sector_tag: 'sms_outbound',
      recorded_at: now,
    });

    let twilioCalled = false;
    const result = await sendDirectTwilioSms(
      {
        from: '+447700900000',
        to: '+447911123456',
        body: 'Hello',
      },
      { tenantId: METER_TENANT, enforceAllowance: true },
      {
        adminClient: admin,
        createMessage: async () => {
          twilioCalled = true;
          return { sid: 'SM_should_not_send', numSegments: 1 };
        },
      },
    );

    expect(result.success).toBe(false);
    expect(result.allowanceBlocked).toBe(true);
    expect(twilioCalled).toBe(false);
  });

  test('twilio-sms helper exports metering hook for webhook path', async () => {
    const handlerSrc = readFileSync(
      join(process.cwd(), 'src/lib/twilio-sms/handle-inbound-sms.ts'),
      'utf8',
    );
    expect(handlerSrc).toContain('recordOutboundSmsUsage');
    expect(handlerSrc).not.toContain('checkSmsAllowance');
    expect(handlerSrc).toContain('Do not block the reply when allowance is exhausted');
  });
});