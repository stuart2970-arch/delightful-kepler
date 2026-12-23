import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { encryptToken } from '../src/lib/crypto';
import { PLAYWRIGHT_META_MOCK_LOG } from '../src/lib/meta';
import { ukSlotUtcIso, nextUkWeekdayDate } from './helpers/uk-future-weekday';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const secret = process.env.META_APP_SECRET || 'test_meta_app_secret_123';
const seedTenantId = '10000000-0000-0000-0000-000000000001';
const seedBotId = 'e0000000-0000-0000-0000-000000000001';
const seedServiceId = '40000000-0000-0000-0000-000000000001';
const sarahId = '30000000-0000-0000-0000-000000000003';
const phoneNumberId = 'wa4_phone_number_id_acme';
const displayPhone = '+447700900111';
const customerWaId = '447700900222';

type MetaMockCall = {
  kind: string;
  text?: string;
  templateName?: string;
  to?: string;
};

function sign(rawBody: string): string {
  const hex = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${hex}`;
}

function inboundPayload(opts: {
  text: string;
  messageId: string;
  from?: string;
  timestamp?: string;
  phoneId?: string;
}) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'wa4_waba_acme',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: displayPhone,
                phone_number_id: opts.phoneId || phoneNumberId,
              },
              contacts: [{ profile: { name: 'WhatsApp Guest' }, wa_id: opts.from || customerWaId }],
              messages: [
                {
                  from: opts.from || customerWaId,
                  id: opts.messageId,
                  timestamp: opts.timestamp || String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: opts.text },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

function readMockCalls(): MetaMockCall[] {
  if (!fs.existsSync(PLAYWRIGHT_META_MOCK_LOG)) return [];
  return fs
    .readFileSync(PLAYWRIGHT_META_MOCK_LOG, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as MetaMockCall);
}

function clearMockLog() {
  fs.writeFileSync(PLAYWRIGHT_META_MOCK_LOG, '');
}

async function postWhatsApp(
  request: import('@playwright/test').APIRequestContext,
  payload: string,
  headers?: Record<string, string>,
) {
  return request.post('/api/webhooks/meta', {
    headers: {
      'Content-Type': 'application/json',
      'x-hub-signature-256': sign(payload),
      ...headers,
    },
    data: payload,
  });
}

test.describe('WA-4 WhatsApp reply engine parity', () => {
  test.beforeAll(async () => {
    process.env.TOKEN_ENC_KEY =
      process.env.TOKEN_ENC_KEY || 'local_test_token_enc_key_32bytes!!';

    await supabaseAdmin
      .from('tenants')
      .update({ booking_mode: 'single_calendar' })
      .eq('id', seedTenantId);

    await supabaseAdmin
      .from('staff')
      .update({ google_calendar_id: 'primary', calendar_provider: 'google', working_days: null })
      .eq('id', sarahId);

    await supabaseAdmin.from('tenant_integrations').upsert(
      [{ tenant_id: seedTenantId, provider: 'google_calendar', refresh_token: 'mock_google_refresh_token' }],
      { onConflict: 'tenant_id,provider' },
    );

    await supabaseAdmin
      .from('chatbots')
      .update({
        whatsapp_phone_number_id: phoneNumberId,
        configuration_json: {
          welcome_message: 'Hello! I am the Acme support bot. How can I help you?',
          agent_name: 'Acme Reception',
          agent_role: 'salon receptionist',
          businessName: 'Acme Corp',
          timezone: 'Europe/London',
        },
      })
      .eq('id', seedBotId);

    await supabaseAdmin.from('whatsapp_accounts').upsert(
      {
        tenant_id: seedTenantId,
        waba_id: 'wa4_waba_acme',
        phone_number_id: phoneNumberId,
        display_phone: displayPhone,
        display_name: 'Acme Corp',
        status: 'connected',
        business_token_enc: encryptToken('wa4_test_business_token'),
      },
      { onConflict: 'phone_number_id' },
    );

    const { data: existingAddon } = await supabaseAdmin
      .from('tenant_active_addons')
      .select('id')
      .eq('tenant_id', seedTenantId)
      .eq('addon_catalog_id', 'whatsapp_addon')
      .maybeSingle();
    if (existingAddon?.id) {
      await supabaseAdmin
        .from('tenant_active_addons')
        .update({ is_active: true })
        .eq('id', existingAddon.id);
    } else {
      await supabaseAdmin.from('tenant_active_addons').insert({
        tenant_id: seedTenantId,
        addon_catalog_id: 'whatsapp_addon',
        is_active: true,
      });
    }
  });

  test.beforeEach(() => {
    clearMockLog();
  });

  test.afterAll(async () => {
    await supabaseAdmin.from('whatsapp_accounts').delete().eq('phone_number_id', phoneNumberId);
    await supabaseAdmin.from('whatsapp_contacts').delete().eq('tenant_id', seedTenantId).eq('wa_id', customerWaId);
  });

  test('books a real appointment over WhatsApp using the shared calendar engine', async ({ request }) => {
    const bookDate = nextUkWeekdayDate(new Date(), 8);
    const start = ukSlotUtcIso(bookDate, '10:00');
    const end = ukSlotUtcIso(bookDate, '11:00');
    const email = `wa4_book_${Date.now()}@example.com`;
    const from = `4477009${String(Date.now()).slice(-5)}`;
    const payload = inboundPayload({
      text: `Please book my Haircut. Name WhatsApp Guest, email ${email}`,
      messageId: `wamid.wa4.book.${Date.now()}`,
      from,
    });

    const res = await postWhatsApp(request, payload, {
      'x-mock-model-reply': `[BOOK_MEETING: ${sarahId}, ${seedServiceId}, WhatsApp Guest, ${email}, ${from}, ${start}, ${end}]`,
    });
    expect(res.status()).toBe(200);

    const { data: appointment } = await supabaseAdmin
      .from('appointments')
      .select('id, customer_email, tenant_id')
      .eq('customer_email', email)
      .maybeSingle();
    expect(appointment?.id).toBeTruthy();
    expect(appointment?.tenant_id).toBe(seedTenantId);

    const outbound = readMockCalls().filter((call) => call.kind === 'text');
    expect(outbound.length).toBeGreaterThan(0);
    expect(outbound.some((call) => (call.text || '').toLowerCase().includes('confirmed'))).toBe(true);
    expect(outbound.some((call) => (call.text || '').includes('[BOOK_MEETING'))).toBe(false);

    await supabaseAdmin.from('appointments').delete().eq('customer_email', email);
    await supabaseAdmin.from('whatsapp_contacts').delete().eq('tenant_id', seedTenantId).eq('wa_id', from);
  });

  test('sends a free-form reply inside the 24-hour customer service window', async ({ request }) => {
    const payload = inboundPayload({
      text: 'What are your opening hours?',
      messageId: `wamid.wa4.inside.${Date.now()}`,
    });
    const res = await postWhatsApp(request, payload, {
      'x-mock-model-reply': 'We are open Monday to Friday, 9am to 5pm.',
    });
    expect(res.status()).toBe(200);

    const calls = readMockCalls();
    expect(calls.some((call) => call.kind === 'text' && (call.text || '').includes('Monday to Friday'))).toBe(
      true,
    );
    expect(calls.some((call) => call.kind === 'template')).toBe(false);
  });

  test('sends an approved template instead of a free-form reply outside the 24-hour window', async ({
    request,
  }) => {
    const staleUnix = String(Math.floor((Date.now() - 25 * 60 * 60 * 1000) / 1000));
    const payload = inboundPayload({
      text: 'Are you still there?',
      messageId: `wamid.wa4.outside.${Date.now()}`,
      timestamp: staleUnix,
    });
    const res = await postWhatsApp(request, payload, {
      'x-mock-model-reply': 'This free-form reply must not be sent outside the window.',
    });
    expect(res.status()).toBe(200);

    const calls = readMockCalls();
    expect(calls.some((call) => call.kind === 'template' && call.templateName === 'booking_link')).toBe(true);
    expect(
      calls.some(
        (call) => call.kind === 'text' && (call.text || '').includes('must not be sent outside the window'),
      ),
    ).toBe(false);
  });

  test('honours STOP and START without sending an AI booking reply', async ({ request }) => {
    const stopPayload = inboundPayload({
      text: 'STOP',
      messageId: `wamid.wa4.stop.${Date.now()}`,
    });
    const stopRes = await postWhatsApp(request, stopPayload);
    expect(stopRes.status()).toBe(200);

    const { data: optedOut } = await supabaseAdmin
      .from('whatsapp_contacts')
      .select('opted_out')
      .eq('tenant_id', seedTenantId)
      .eq('wa_id', customerWaId)
      .maybeSingle();
    expect(optedOut?.opted_out).toBe(true);

    const stopCalls = readMockCalls().filter((call) => call.kind === 'text');
    expect(stopCalls.some((call) => (call.text || '').includes('unsubscribed'))).toBe(true);

    clearMockLog();
    const ignoredPayload = inboundPayload({
      text: 'Please book me in tomorrow',
      messageId: `wamid.wa4.optedout.${Date.now()}`,
    });
    const ignoredRes = await postWhatsApp(request, ignoredPayload, {
      'x-mock-model-reply': 'This opted-out reply must not be sent.',
    });
    expect(ignoredRes.status()).toBe(200);
    expect(readMockCalls().some((call) => (call.text || '').includes('must not be sent'))).toBe(false);

    clearMockLog();
    const startPayload = inboundPayload({
      text: 'START',
      messageId: `wamid.wa4.start.${Date.now()}`,
    });
    const startRes = await postWhatsApp(request, startPayload);
    expect(startRes.status()).toBe(200);

    const { data: optedIn } = await supabaseAdmin
      .from('whatsapp_contacts')
      .select('opted_out')
      .eq('tenant_id', seedTenantId)
      .eq('wa_id', customerWaId)
      .maybeSingle();
    expect(optedIn?.opted_out).toBe(false);

    const startCalls = readMockCalls().filter((call) => call.kind === 'text');
    expect(startCalls.some((call) => (call.text || '').toLowerCase().includes('resubscribed'))).toBe(true);
  });

  test('does not answer an unmatched WhatsApp number with another business chatbot', async ({
    request,
  }) => {
    const payload = inboundPayload({
      text: 'Hello from an unknown number',
      messageId: `wamid.wa4.unmatched.${Date.now()}`,
      phoneId: 'wa4_unmatched_phone_id',
      from: '447700900333',
    });
    const res = await postWhatsApp(request, payload, {
      'x-mock-model-reply': 'Acme fallback reply must not be used.',
    });
    expect(res.status()).toBe(200);
    expect(readMockCalls().some((call) => (call.text || '').includes('fallback reply'))).toBe(false);
    expect(readMockCalls().some((call) => call.kind === 'text' || call.kind === 'template')).toBe(false);
  });
});
