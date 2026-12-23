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
        id: 'waba_wa2_test',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '+447700900555',
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'WA2 Customer' }, wa_id: from }],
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

async function postInbound(request: { post: Function }, phoneNumberId: string, messageId: string, from: string, text: string) {
  const payload = inboundPayload(phoneNumberId, messageId, from, text);
  return request.post('/api/webhooks/meta', {
    headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': `sha256=${signMetaPayload(payload)}`,
    },
    data: payload,
  });
}

test.describe('WA-2 WhatsApp entitlement gate', () => {
  const stamp = Date.now();
  const connectedPhoneId = `phone_wa2_connected_${stamp}`;
  const pendingPhoneId = `phone_wa2_pending_${stamp}`;
  let tenantId: string | null = null;
  let ownerUserId: string | null = null;
  const ownerEmail = `wa2.owner.${stamp}@test.styleflo.ai`;

  test.beforeAll(async () => {
    if (!supabaseAdmin) throw new Error('Local Supabase service role is required');

    const { data: tenant, error } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA2 Salon ${stamp}`,
        domain: `wa2-${stamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    if (error || !tenant) throw new Error(error?.message || 'tenant insert failed');
    tenantId = tenant.id;

    await supabaseAdmin.from('chatbots').insert({ tenant_id: tenantId, name: `WA2 Bot ${stamp}` });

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

    await supabaseAdmin.from('whatsapp_accounts').insert([
      {
        tenant_id: tenantId,
        waba_id: `waba_wa2_connected_${stamp}`,
        phone_number_id: connectedPhoneId,
        display_phone: '+447700900555',
        display_name: `WA2 Salon ${stamp}`,
        mode: 'cloud',
        status: 'connected',
        business_token_enc: encryptToken('wa2-business-token'),
      },
      {
        tenant_id: tenantId,
        waba_id: `waba_wa2_pending_${stamp}`,
        phone_number_id: pendingPhoneId,
        display_phone: '+447700900556',
        display_name: `WA2 Salon pending ${stamp}`,
        mode: 'cloud',
        status: 'pending',
        business_token_enc: encryptToken('wa2-pending-token'),
      },
    ]);
  });

  test.afterAll(async () => {
    if (!supabaseAdmin || !tenantId) return;
    await supabaseAdmin.from('system_email_log').delete().eq('tenant_id', tenantId);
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

  test('connected number without an active WhatsApp bolt-on gets no AI reply and notifies once', async ({ request }) => {
    if (!supabaseAdmin || !tenantId) throw new Error('seed missing');

    const first = await postInbound(request, connectedPhoneId, `wamid.wa2.noaddon.1.${stamp}`, '447700900601', 'Can I book Friday?');
    expect(first.status()).toBe(200);
    const second = await postInbound(request, connectedPhoneId, `wamid.wa2.noaddon.2.${stamp}`, '447700900601', 'Are you open Saturday?');
    expect(second.status()).toBe(200);

    const { data: inbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('direction', 'inbound');
    expect((inbound || []).length).toBeGreaterThanOrEqual(2);

    const { data: outbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('direction', 'outbound');
    expect(outbound || []).toHaveLength(0);

    const { data: conversations } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('tenant_id', tenantId);
    expect(conversations || []).toHaveLength(0);

    const { data: emails } = await supabaseAdmin
      .from('system_email_log')
      .select('id, template_key, idempotency_key')
      .eq('tenant_id', tenantId)
      .eq('template_key', 'system.whatsapp.replies-blocked');
    expect(emails || []).toHaveLength(1);
  });

  test('active bolt-on with a number that is not connected gets no AI reply', async ({ request }) => {
    if (!supabaseAdmin || !tenantId) throw new Error('seed missing');

    await supabaseAdmin.from('tenant_active_addons').insert({
      tenant_id: tenantId,
      addon_catalog_id: 'whatsapp_addon',
      is_active: true,
    });

    const res = await postInbound(request, pendingPhoneId, `wamid.wa2.pending.${stamp}`, '447700900602', 'Hello from pending');
    expect(res.status()).toBe(200);

    const { data: outbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('direction', 'outbound');
    expect(outbound || []).toHaveLength(0);
  });

  test('active bolt-on and connected account sends an AI reply', async ({ request }) => {
    if (!supabaseAdmin || !tenantId) throw new Error('seed missing');

    const res = await postInbound(request, connectedPhoneId, `wamid.wa2.allowed.${stamp}`, '447700900603', 'What time do you open?');
    expect(res.status()).toBe(200);

    const { data: outbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('id, tenant_id, direction')
      .eq('tenant_id', tenantId)
      .eq('direction', 'outbound');
    expect((outbound || []).length).toBeGreaterThanOrEqual(1);
  });
});
