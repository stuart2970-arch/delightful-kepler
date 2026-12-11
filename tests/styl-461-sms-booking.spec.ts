import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import path from 'node:path';
import dotenv from 'dotenv';
import { ukSlotUtcIso, nextUkWeekdayDate } from './helpers/uk-future-weekday';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const seedTenantId = '10000000-0000-0000-0000-000000000001';
const seedBotId = 'e0000000-0000-0000-0000-000000000001';
const seedServiceId = '40000000-0000-0000-0000-000000000001';
const sarahId = '30000000-0000-0000-0000-000000000003';
const businessSmsNumber = '+447446900875';
const customerFrom = '+447970819149';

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

test.describe('STYL-461 SMS booking via Twilio webhook', () => {
  test.beforeAll(async () => {
    await supabaseAdmin
      .from('tenants')
      .update({ twilio_mobile_number: businessSmsNumber, booking_mode: 'single_calendar' })
      .eq('id', seedTenantId);

    await supabaseAdmin
      .from('staff')
      .update({ google_calendar_id: 'primary', calendar_provider: 'google', working_days: null })
      .eq('id', sarahId);

    await supabaseAdmin.from('tenant_integrations').upsert(
      [{ tenant_id: seedTenantId, provider: 'google_calendar', refresh_token: 'mock_google_refresh_token' }],
      { onConflict: 'tenant_id,provider' },
    );
  });

  test('unknown business number does not use another tenant bot', async ({ request }) => {
    const res = await postSms(request, {
      from: customerFrom,
      to: '+447700900999',
      body: 'Hello, can I book a Haircut?',
    });
    expect(res.status()).toBe(200);
    const xml = await res.text();
    expect(extractTwimlMessage(xml)).toBe('');
    expect(xml).not.toContain('Acme');
  });

  test('unavailable slot is refused and alternatives are offered', async ({ request }) => {
    const bookDate = nextUkWeekdayDate(new Date(), 5);
    const start = ukSlotUtcIso(bookDate, '14:00');
    const end = ukSlotUtcIso(bookDate, '14:30');
    const emailHold = `styl461_hold_${Date.now()}@example.com`;
    const emailRetry = `styl461_retry_${Date.now()}@example.com`;

    const firstBook = await postSms(
      request,
      {
        from: '+447911000001',
        to: businessSmsNumber,
        body: 'Book 2pm please',
      },
      {
        'x-mock-model-reply': `[BOOK_MEETING: ${sarahId}, ${seedServiceId}, Hold Slot, ${emailHold}, +447911000001, ${start}, ${end}]`,
      },
    );
    expect(firstBook.status()).toBe(200);
    expect(extractTwimlMessage(await firstBook.text())).toContain('confirmed');

    const availability = await postSms(
      request,
      {
        from: customerFrom,
        to: businessSmsNumber,
        body: 'I need Tuesday at 2pm please',
      },
      {
        'x-mock-model-reply': `[CHECK_AVAILABILITY: ${sarahId}, ${seedServiceId}, ${start}, ${end}]`,
        'x-mock-pass2-reply':
          'Sorry, 2pm is not available. I can offer 10:00 or 11:30 that day. Which time suits you?',
      },
    );
    expect(availability.status()).toBe(200);
    const availMsg = extractTwimlMessage(await availability.text());
    expect(availMsg.toLowerCase()).toMatch(/not available|10:00|11:30/);

    const bookAttempt = await postSms(
      request,
      {
        from: customerFrom,
        to: businessSmsNumber,
        body: `Book 2pm anyway. Email ${emailRetry}`,
      },
      {
        'x-mock-model-reply': `[BOOK_MEETING: ${sarahId}, ${seedServiceId}, Retry Guest, ${emailRetry}, ${customerFrom}, ${start}, ${end}]`,
      },
    );
    expect(bookAttempt.status()).toBe(200);
    const bookMsg = extractTwimlMessage(await bookAttempt.text());
    expect(bookMsg).not.toMatch(/all set/i);
    expect(bookMsg.toLowerCase()).toMatch(/taken|could not|sorry|try another/);

    await supabaseAdmin.from('appointments').delete().in('customer_email', [emailHold, emailRetry]);
  });

  test('successful booking creates an appointment and stores sms channel', async ({ request }) => {
    const bookDate = nextUkWeekdayDate(new Date(), 10);
    const start = ukSlotUtcIso(bookDate, '09:15');
    const end = ukSlotUtcIso(bookDate, '09:45');
    const email = `styl461_book_${Date.now()}@example.com`;
    const bookFrom = `+447922${String(Date.now()).slice(-6)}`;
    const senderSession = `twilio_sms_${bookFrom.replace(/[^\d+]/g, '')}`;

    const res = await postSms(
      request,
      {
        from: bookFrom,
        to: businessSmsNumber,
        body: `Please book my Haircut. Name StyleFlo SMS Guest, email ${email}`,
      },
      {
        'x-mock-model-reply': `[BOOK_MEETING: ${sarahId}, ${seedServiceId}, StyleFlo SMS Guest, ${email}, ${bookFrom}, ${start}, ${end}]`,
      },
    );
    expect(res.status()).toBe(200);
    const msg = extractTwimlMessage(await res.text());
    expect(msg).toContain('confirmed');
    expect(msg).toContain(email);
    expect(msg).not.toContain('[BOOK_MEETING');

    const { data: appointment } = await supabaseAdmin
      .from('appointments')
      .select('id, customer_email')
      .eq('customer_email', email)
      .maybeSingle();
    expect(appointment?.id).toBeTruthy();

    const { data: conversation } = await supabaseAdmin
      .from('conversations')
      .select('id, channel')
      .eq('tenant_id', seedTenantId)
      .eq('chatbot_id', seedBotId)
      .eq('user_session_id', senderSession)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    expect(conversation?.channel).toBe('sms');

    await supabaseAdmin.from('appointments').delete().eq('customer_email', email);
  });

  test('email is requested before confirming when only a time is given', async ({ request }) => {
    const res = await postSms(
      request,
      {
        from: customerFrom,
        to: businessSmsNumber,
        body: 'Can I have Tuesday at 11am?',
      },
      {
        'x-mock-model-reply':
          'I can help with that. Please reply with your full name and email address so I can confirm the booking.',
      },
    );
    expect(res.status()).toBe(200);
    const msg = extractTwimlMessage(await res.text());
    expect(msg.toLowerCase()).toMatch(/email/);
    expect(msg).not.toMatch(/you are all set/i);
  });
});