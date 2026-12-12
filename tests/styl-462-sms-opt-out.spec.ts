import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import path from 'node:path';
import dotenv from 'dotenv';
import { sendDirectTwilioSms } from '@/lib/twilio-sms';
import { isSmsOptedOut } from '@/lib/twilio-sms/opt-out';
import { buildSmsUserSessionId } from '@/lib/twilio-sms/session';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const acmeTenantId = '10000000-0000-0000-0000-000000000001';
const globexTenantId = '10000000-0000-0000-0000-000000000002';
const businessSmsNumber = '+447446900875';
const globexSmsNumber = '+447700900002';
const stopCustomer = '+447700900462';
const proseCustomer = '+447700900463';
const optInCustomer = '+447700900464';
const foreignCustomer = '+447700900465';

function extractTwimlMessage(xml: string): string {
  const match = xml.match(/<Message[^>]*>([\s\S]*?)<\/Message>/);
  return match?.[1]?.trim() || '';
}

async function postSms(
  request: import('@playwright/test').APIRequestContext,
  fields: { from: string; to: string; body: string },
  headers?: Record<string, string>,
) {
  const params = new URLSearchParams();
  params.append('From', fields.from);
  params.append('To', fields.to);
  params.append('Body', fields.body);
  return request.post('/api/webhooks/twilio/sms', {
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    data: params.toString(),
  });
}

async function signIn(email: string): Promise<SupabaseClient> {
  const client = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password: 'password123' });
  if (error) throw new Error(`Sign-in failed for ${email}: ${error.message}`);
  return client;
}

test.describe('STYL-462 SMS STOP and opt-out', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => {
    await supabaseAdmin
      .from('tenants')
      .update({ twilio_mobile_number: businessSmsNumber })
      .eq('id', acmeTenantId);
    await supabaseAdmin
      .from('tenants')
      .update({ twilio_mobile_number: globexSmsNumber })
      .eq('id', globexTenantId);
    await supabaseAdmin
      .from('sms_opt_outs')
      .delete()
      .in('customer_phone_e164', [stopCustomer, proseCustomer, optInCustomer, foreignCustomer]);
  });

  test.afterAll(async () => {
    await supabaseAdmin
      .from('sms_opt_outs')
      .delete()
      .in('customer_phone_e164', [stopCustomer, proseCustomer, optInCustomer, foreignCustomer]);
    await supabaseAdmin.from('tenants').update({ twilio_mobile_number: null }).eq('id', globexTenantId);
    const sessionId = buildSmsUserSessionId(proseCustomer);
    const { data: conversations } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('tenant_id', acmeTenantId)
      .eq('user_session_id', sessionId);
    const ids = (conversations || []).map((row) => row.id);
    if (ids.length) {
      await supabaseAdmin.from('messages').delete().in('conversation_id', ids);
      await supabaseAdmin.from('conversations').delete().in('id', ids);
    }
  });

  test('STOP records an opt-out, skips the assistant, and blocks a proactive send', async ({ request }) => {
    const res = await postSms(request, {
      from: stopCustomer,
      to: businessSmsNumber,
      body: 'stop',
    });
    expect(res.status()).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('<Response');
    expect(xml).not.toContain('<Message');
    expect(extractTwimlMessage(xml)).toBe('');

    const { data: conversation } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('user_session_id', buildSmsUserSessionId(stopCustomer))
      .maybeSingle();
    expect(conversation).toBeNull();

    expect(await isSmsOptedOut(acmeTenantId, '07700900462', supabaseAdmin)).toBe(true);
    expect(await isSmsOptedOut(businessSmsNumber, stopCustomer, supabaseAdmin)).toBe(true);
    expect(await isSmsOptedOut(globexTenantId, stopCustomer, supabaseAdmin)).toBe(false);

    let calls = 0;
    const skipped = await sendDirectTwilioSms(
      {
        from: businessSmsNumber,
        to: stopCustomer,
        body: 'Reminder from Acme: your appointment is tomorrow.',
        tenantId: acmeTenantId,
      },
      { tenantId: acmeTenantId },
      {
        supabase: supabaseAdmin,
        createMessage: async () => {
          calls += 1;
          return { sid: 'SM_mock_should_not_send' };
        },
      },
    );
    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('sms_opt_out');
    expect(calls).toBe(0);

    const { data: row } = await supabaseAdmin
      .from('sms_opt_outs')
      .select('reason, lifted_at, tenant_id')
      .eq('tenant_id', acmeTenantId)
      .eq('customer_phone_e164', stopCustomer)
      .maybeSingle();
    expect(row).toMatchObject({ reason: 'stop', lifted_at: null, tenant_id: acmeTenantId });
  });

  test('STOP please stays with the assistant and does not opt the customer out', async ({ request }) => {
    const res = await postSms(
      request,
      {
        from: proseCustomer,
        to: businessSmsNumber,
        body: 'STOP please',
      },
      { 'x-mock-model-reply': 'I can help you cancel that appointment. What name is it under?' },
    );
    expect(res.status()).toBe(200);
    const message = extractTwimlMessage(await res.text());
    expect(message).toContain('What name is it under?');
    expect(await isSmsOptedOut(acmeTenantId, proseCustomer, supabaseAdmin)).toBe(false);
  });

  test('START, UNSTOP and YES lift the opt-out so a later send is allowed', async ({ request }) => {
    await postSms(request, { from: optInCustomer, to: businessSmsNumber, body: 'UNSUBSCRIBE' });
    expect(await isSmsOptedOut(acmeTenantId, optInCustomer, supabaseAdmin)).toBe(true);

    const start = await postSms(request, { from: optInCustomer, to: businessSmsNumber, body: 'YES' });
    expect(start.status()).toBe(200);
    expect(await start.text()).not.toContain('<Message');
    expect(await isSmsOptedOut(acmeTenantId, optInCustomer, supabaseAdmin)).toBe(false);

    let calls = 0;
    const sent = await sendDirectTwilioSms(
      { from: businessSmsNumber, to: optInCustomer, body: 'Reminder from Acme.', tenantId: acmeTenantId },
      { tenantId: acmeTenantId, enforceAllowance: false },
      {
        supabase: supabaseAdmin,
        createMessage: async () => {
          calls += 1;
          return { sid: 'SM_mock_after_start' };
        },
      },
    );
    expect(sent.success).toBe(true);
    expect(sent.messageSid).toBe('SM_mock_after_start');
    expect(calls).toBe(1);
  });

  test('a Twilio 21610 error records the opt-out without a second send', async () => {
    const blocked = await sendDirectTwilioSms(
      { from: businessSmsNumber, to: foreignCustomer, body: 'Reminder from Acme.', tenantId: acmeTenantId },
      { tenantId: acmeTenantId, enforceAllowance: false },
      {
        supabase: supabaseAdmin,
        createMessage: async () => {
          const error = new Error('Attempt to send to unsubscribed recipient') as Error & { code: number };
          error.code = 21610;
          throw error;
        },
      },
    );
    expect(blocked.reason).toBe('twilio_21610');
    expect(await isSmsOptedOut(businessSmsNumber, foreignCustomer, supabaseAdmin)).toBe(true);

    const { data: row } = await supabaseAdmin
      .from('sms_opt_outs')
      .select('reason')
      .eq('customer_phone_e164', foreignCustomer)
      .maybeSingle();
    expect(row?.reason).toBe('twilio_21610');
  });

  test('another tenant cannot read the opt-out, and an unknown number is not stored', async ({ request }) => {
    const acme = await signIn('admin@acme.com');
    const globex = await signIn('staff@globex.com');
    const anon = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: ownRows, error: ownError } = await acme
      .from('sms_opt_outs')
      .select('customer_phone_e164, tenant_id')
      .eq('customer_phone_e164', stopCustomer);
    expect(ownError).toBeNull();
    expect(ownRows?.some((row) => row.tenant_id === acmeTenantId)).toBe(true);

    const { data: otherRows, error: otherError } = await globex
      .from('sms_opt_outs')
      .select('customer_phone_e164')
      .eq('customer_phone_e164', stopCustomer);
    expect(otherError).toBeNull();
    expect(otherRows || []).toHaveLength(0);

    const { data: anonRows, error: anonError } = await anon
      .from('sms_opt_outs')
      .select('id')
      .eq('customer_phone_e164', stopCustomer);
    expect(anonRows || []).toHaveLength(0);
    expect(anonError === null || anonError.code === '42501').toBe(true);

    const { error: insertError } = await acme.from('sms_opt_outs').insert({
      tenant_id: acmeTenantId,
      business_phone_e164: businessSmsNumber,
      customer_phone_e164: '+447700900499',
      reason: 'manual',
    });
    expect(insertError).toBeTruthy();

    const unknown = await postSms(request, {
      from: '+447700900498',
      to: '+447700900999',
      body: 'STOP',
    });
    expect(unknown.status()).toBe(200);
    expect(await unknown.text()).not.toContain('<Message');
    const { data: stray } = await supabaseAdmin
      .from('sms_opt_outs')
      .select('id')
      .eq('customer_phone_e164', '+447700900498');
    expect(stray || []).toHaveLength(0);
  });
});
