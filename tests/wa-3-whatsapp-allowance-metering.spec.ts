import { test, expect } from '@playwright/test';
import crypto from 'crypto';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { encryptToken } from '../src/lib/crypto';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseAdmin = serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

const secret = process.env.META_APP_SECRET || 'test_meta_app_secret_123';

function signMetaPayload(payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function inboundPayload(phoneNumberId: string, messageId: string, from: string, text: string): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba_wa3_test',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '+447700900777',
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'WA3 Customer' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  text: { body: text },
                  type: 'text',
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

function statusPayload(messageId: string): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba_wa3_test',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '+447700900777',
                phone_number_id: 'unused',
              },
              statuses: [
                {
                  id: messageId,
                  status: 'delivered',
                  timestamp: '1734860001',
                  recipient_id: '447700900777',
                  pricing: { billable: true, category: 'service' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

async function postSigned(request: { post: Function }, payload: string) {
  return request.post('/api/webhooks/meta', {
    headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': `sha256=${signMetaPayload(payload)}`,
    },
    data: payload,
  });
}

test.describe('WA-3 WhatsApp allowance metering', () => {
  const stamp = Date.now();
  const phoneNumberId = `phone_wa3_${stamp}`;
  let tenantId: string | null = null;
  let ownerUserId: string | null = null;
  const ownerEmail = `wa3.owner.${stamp}@test.styleflo.ai`;

  test.beforeAll(async () => {
    if (!supabaseAdmin) throw new Error('Local Supabase service role is required');

    const { data: tenant, error } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA3 Salon ${stamp}`,
        domain: `wa3-${stamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    if (error || !tenant) throw new Error(error?.message || 'tenant insert failed');
    tenantId = tenant.id;

    await supabaseAdmin.from('chatbots').insert({ tenant_id: tenantId, name: `WA3 Bot ${stamp}` });
    await supabaseAdmin.from('tenant_active_addons').insert({
      tenant_id: tenantId,
      addon_catalog_id: 'whatsapp_addon',
      is_active: true,
    });

    const { data: owner } = await supabaseAdmin.auth.admin.createUser({
      email: ownerEmail,
      password: 'password123',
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

    await supabaseAdmin.from('whatsapp_accounts').insert({
      tenant_id: tenantId,
      waba_id: `waba_wa3_${stamp}`,
      phone_number_id: phoneNumberId,
      display_phone: '+447700900777',
      display_name: `WA3 Salon ${stamp}`,
      mode: 'cloud',
      status: 'connected',
      business_token_enc: encryptToken('wa3-business-token'),
    });
  });

  test.afterAll(async () => {
    if (!supabaseAdmin || !tenantId) return;
    await supabaseAdmin.from('system_email_log').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('usage_logs').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('usage_ledger').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('whatsapp_messages').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('whatsapp_contacts').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('whatsapp_usage_daily').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('tenant_active_addons').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('whatsapp_accounts').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('messages').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('conversations').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('chatbots').delete().eq('tenant_id', tenantId);
    if (ownerUserId) await supabaseAdmin.auth.admin.deleteUser(ownerUserId);
    await supabaseAdmin.from('tenants').delete().eq('id', tenantId);
  });

  test('one outbound AI reply writes one whatsapp_messages ledger consumption', async ({ request }) => {
    if (!supabaseAdmin || !tenantId) throw new Error('seed missing');

    const inboundId = `wamid.wa3.ai.${stamp}`;
    const res = await postSigned(request, inboundPayload(phoneNumberId, inboundId, '447700900801', 'Hello WA3'));
    expect(res.status()).toBe(200);

    const { data: outbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('wa_message_id')
      .eq('tenant_id', tenantId)
      .eq('direction', 'outbound');
    expect((outbound || []).length).toBe(1);

    const { data: ledger } = await supabaseAdmin
      .from('usage_ledger')
      .select('quantity, usage_type, feature_id')
      .eq('tenant_id', tenantId)
      .eq('feature_id', 'whatsapp_messages')
      .eq('usage_type', 'consumption');
    expect(ledger || []).toHaveLength(1);
    expect(ledger?.[0]?.quantity).toBe(1);

    const today = new Date().toISOString().split('T')[0];
    const { data: dailyBefore } = await supabaseAdmin
      .from('whatsapp_usage_daily')
      .select('outbound')
      .eq('tenant_id', tenantId)
      .eq('date', today)
      .maybeSingle();
    expect(dailyBefore?.outbound).toBe(1);

    const statusRes = await postSigned(request, statusPayload(outbound![0].wa_message_id));
    expect(statusRes.status()).toBe(200);

    const { data: dailyAfter } = await supabaseAdmin
      .from('whatsapp_usage_daily')
      .select('outbound')
      .eq('tenant_id', tenantId)
      .eq('date', today)
      .maybeSingle();
    expect(dailyAfter?.outbound).toBe(1);

    const { data: ledgerAfter } = await supabaseAdmin
      .from('usage_ledger')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('feature_id', 'whatsapp_messages')
      .eq('usage_type', 'consumption');
    expect(ledgerAfter || []).toHaveLength(1);
  });

  test('when the allowance is used up the AI takes a message and emails the business', async ({ request }) => {
    if (!supabaseAdmin || !tenantId) throw new Error('seed missing');

    const { data: catalog } = await supabaseAdmin
      .from('addon_catalog')
      .select('included_messages')
      .eq('id', 'whatsapp_addon')
      .maybeSingle();
    const included = Number(catalog?.included_messages || 500);

    await supabaseAdmin.from('usage_ledger').delete().eq('tenant_id', tenantId).eq('usage_type', 'consumption');
    await supabaseAdmin.from('usage_ledger').insert({
      tenant_id: tenantId,
      feature_id: 'whatsapp_messages',
      quantity: included,
      usage_type: 'consumption',
      recorded_at: new Date().toISOString(),
    });

    const inboundId = `wamid.wa3.runout.${stamp}`;
    const res = await postSigned(
      request,
      inboundPayload(phoneNumberId, inboundId, '447700900802', 'Please call me back about a booking'),
    );
    expect(res.status()).toBe(200);

    const { data: taken } = await supabaseAdmin
      .from('system_email_log')
      .select('id, template_key')
      .eq('tenant_id', tenantId)
      .eq('template_key', 'system.whatsapp.message-taken');
    expect((taken || []).length).toBeGreaterThanOrEqual(1);

    const { data: runoutMail } = await supabaseAdmin
      .from('system_email_log')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('template_key', 'system.whatsapp.allowance-runout');
    expect((runoutMail || []).length).toBeGreaterThanOrEqual(1);

    const { data: consumption } = await supabaseAdmin
      .from('usage_ledger')
      .select('quantity')
      .eq('tenant_id', tenantId)
      .eq('feature_id', 'whatsapp_messages')
      .eq('usage_type', 'consumption');
    const total = (consumption || []).reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    expect(total).toBe(included);

    const { data: runoutReply } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('body')
      .eq('tenant_id', tenantId)
      .eq('direction', 'outbound')
      .eq('body', "Thanks, we've passed your message to the salon. They will get back to you.");
    expect((runoutReply || []).length).toBeGreaterThanOrEqual(1);
  });

  test('crossing 80% of the allowance emails a warning once', async ({ request }) => {
    if (!supabaseAdmin || !tenantId) throw new Error('seed missing');

    const { data: catalog } = await supabaseAdmin
      .from('addon_catalog')
      .select('included_messages')
      .eq('id', 'whatsapp_addon')
      .maybeSingle();
    const included = Number(catalog?.included_messages || 500);
    const warningAt = Math.ceil(included * 0.8);

    await supabaseAdmin.from('usage_ledger').delete().eq('tenant_id', tenantId).eq('usage_type', 'consumption');
    await supabaseAdmin.from('system_email_log').delete().eq('tenant_id', tenantId);
    await supabaseAdmin.from('usage_ledger').insert({
      tenant_id: tenantId,
      feature_id: 'whatsapp_messages',
      quantity: warningAt - 1,
      usage_type: 'consumption',
      recorded_at: new Date().toISOString(),
    });

    const res = await postSigned(
      request,
      inboundPayload(phoneNumberId, `wamid.wa3.warn.${stamp}`, '447700900803', 'Are you open tomorrow?'),
    );
    expect(res.status()).toBe(200);

    const { data: warnings } = await supabaseAdmin
      .from('system_email_log')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('template_key', 'system.whatsapp.allowance-warning');
    expect(warnings || []).toHaveLength(1);
  });
});
