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

/**
 * Signs a Meta webhook body the same way production HMAC checks expect.
 */
function signMetaPayload(payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function inboundPayload(phoneNumberId: string, messageId: string, from: string, text: string): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba_wa1_test',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '+447700900111',
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'WA1 Customer' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: messageId,
                  timestamp: '1734860000',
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

test.describe('WA-1 WhatsApp inbound tenant resolution', () => {
  const stamp = Date.now();
  const unmatchedPhoneId = `phone_unmatched_wa1_${stamp}`;
  const matchedPhoneId = `phone_matched_wa1_${stamp}`;
  const otherPhoneId = `phone_other_wa1_${stamp}`;
  let ownerTenantId: string | null = null;
  let otherTenantId: string | null = null;
  let ownerChatbotId: string | null = null;
  let otherChatbotId: string | null = null;

  test.beforeAll(async () => {
    if (!supabaseAdmin) throw new Error('Local Supabase service role is required');

    const { data: ownerTenant, error: ownerErr } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA1 Owner Salon ${stamp}`,
        domain: `wa1-owner-${stamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    if (ownerErr || !ownerTenant) throw new Error(ownerErr?.message || 'owner tenant insert failed');
    ownerTenantId = ownerTenant.id;

    const { data: otherTenant, error: otherErr } = await supabaseAdmin
      .from('tenants')
      .insert({
        company_name: `WA1 Other Salon ${stamp}`,
        domain: `wa1-other-${stamp}.styleflo.ai`,
        plan_tier: 'base_tier',
        is_active: true,
        subscription_status: 'active',
      })
      .select('id')
      .single();
    if (otherErr || !otherTenant) throw new Error(otherErr?.message || 'other tenant insert failed');
    otherTenantId = otherTenant.id;

    const { data: ownerBot } = await supabaseAdmin
      .from('chatbots')
      .insert({ tenant_id: ownerTenantId, name: `WA1 Owner Bot ${stamp}` })
      .select('id')
      .single();
    ownerChatbotId = ownerBot?.id || null;

    // Newer chatbot on the other tenant: the old fallback picked the latest chatbot of any tenant.
    const { data: otherBot } = await supabaseAdmin
      .from('chatbots')
      .insert({
        tenant_id: otherTenantId,
        name: `WA1 Other Bot ${stamp}`,
        created_at: new Date(Date.now() + 60_000).toISOString(),
      })
      .select('id')
      .single();
    otherChatbotId = otherBot?.id || null;

    await supabaseAdmin.from('whatsapp_accounts').insert({
      tenant_id: ownerTenantId,
      waba_id: `waba_owner_wa1_${stamp}`,
      phone_number_id: matchedPhoneId,
      display_phone: '+447700900111',
      display_name: `WA1 Owner Salon ${stamp}`,
      mode: 'cloud',
      status: 'connected',
      business_token_enc: encryptToken('wa1-owner-business-token'),
    });

    await supabaseAdmin.from('tenant_active_addons').insert({
      tenant_id: ownerTenantId,
      addon_catalog_id: 'whatsapp_addon',
      is_active: true,
    });

    await supabaseAdmin.from('whatsapp_accounts').insert({
      tenant_id: otherTenantId,
      waba_id: `waba_other_wa1_${stamp}`,
      phone_number_id: otherPhoneId,
      display_phone: '+447700900222',
      display_name: `WA1 Other Salon ${stamp}`,
      mode: 'cloud',
      status: 'connected',
    });
  });

  test.afterAll(async () => {
    if (!supabaseAdmin) return;
    const tenantIds = [ownerTenantId, otherTenantId].filter(Boolean) as string[];
    if (tenantIds.length === 0) return;
    await supabaseAdmin.from('whatsapp_messages').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('whatsapp_contacts').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('whatsapp_usage_daily').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('tenant_active_addons').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('whatsapp_accounts').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('messages').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('conversations').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('chatbots').delete().in('tenant_id', tenantIds);
    await supabaseAdmin.from('tenants').delete().in('id', tenantIds);
  });

  test('unmatched phone_number_id gets no AI reply and writes no rows under another business', async ({ request }) => {
    if (!supabaseAdmin || !ownerTenantId || !otherTenantId) throw new Error('seed missing');

    const messageId = `wamid.wa1.unmatched.${stamp}`;
    const payload = inboundPayload(unmatchedPhoneId, messageId, '447700900333', 'Hello, can I book?');
    const res = await request.post('/api/webhooks/meta', {
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': `sha256=${signMetaPayload(payload)}`,
      },
      data: payload,
    });

    expect(res.status()).toBe(200);

    const { data: waRows } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('id, tenant_id')
      .eq('wa_message_id', messageId);
    expect(waRows || []).toHaveLength(0);

    const { data: ownerConversations } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('tenant_id', ownerTenantId)
      .eq('user_session_id', 'wa_447700900333');
    expect(ownerConversations || []).toHaveLength(0);

    const { data: otherConversations } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('tenant_id', otherTenantId)
      .eq('user_session_id', 'wa_447700900333');
    expect(otherConversations || []).toHaveLength(0);

    const { data: otherMessages } = await supabaseAdmin
      .from('messages')
      .select('id')
      .eq('tenant_id', otherTenantId)
      .eq('text_content', 'Hello, can I book?');
    expect(otherMessages || []).toHaveLength(0);
  });

  test('matched phone_number_id writes only under the owning business', async ({ request }) => {
    if (!supabaseAdmin || !ownerTenantId || !otherTenantId || !ownerChatbotId) {
      throw new Error('seed missing');
    }

    const messageId = `wamid.wa1.matched.${stamp}`;
    const payload = inboundPayload(matchedPhoneId, messageId, '447700900444', 'What are your opening hours?');
    const res = await request.post('/api/webhooks/meta', {
      headers: {
        'Content-Type': 'application/json',
        'x-hub-signature-256': `sha256=${signMetaPayload(payload)}`,
      },
      data: payload,
    });
    expect(res.status()).toBe(200);

    const { data: inbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('tenant_id, direction')
      .eq('wa_message_id', messageId)
      .maybeSingle();
    expect(inbound?.tenant_id).toBe(ownerTenantId);
    expect(inbound?.direction).toBe('inbound');

    const { data: otherInbound } = await supabaseAdmin
      .from('whatsapp_messages')
      .select('id')
      .eq('tenant_id', otherTenantId)
      .eq('wa_message_id', messageId);
    expect(otherInbound || []).toHaveLength(0);

    const { data: ownerConv } = await supabaseAdmin
      .from('conversations')
      .select('id, chatbot_id, tenant_id')
      .eq('tenant_id', ownerTenantId)
      .eq('user_session_id', 'wa_447700900444')
      .maybeSingle();
    expect(ownerConv?.chatbot_id).toBe(ownerChatbotId);

    const { data: otherConv } = await supabaseAdmin
      .from('conversations')
      .select('id')
      .eq('tenant_id', otherTenantId)
      .eq('user_session_id', 'wa_447700900444');
    expect(otherConv || []).toHaveLength(0);
  });
});
