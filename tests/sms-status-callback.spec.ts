import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import { localTimeToUtc } from '../src/lib/calendar/availability';
import {
  handleTwilioReminderStatus,
  shouldApplyDeliveryStatus,
} from '../src/lib/sms-reminders/delivery-status';
import { recordSmsOptOut } from '../src/lib/sms/sms-opt-out';

const TZ = 'Europe/London';
const ACME = '10000000-0000-0000-0000-000000000001';
const CUSTOMER = '+447700900250';
const AUTH = 'twilio-test-auth-token-styl467';
const STATUS_URL = 'https://staging.styleflo.ai/api/webhooks/twilio/status';

function admin(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL!;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function signedRequest(fields: Record<string, string>, signature = ''): Request {
  const expected = signature || twilio.getExpectedTwilioSignature(AUTH, STATUS_URL, fields);
  return new Request('http://internal/api/webhooks/twilio/status', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': expected,
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'staging.styleflo.ai',
    },
    body: new URLSearchParams(fields).toString(),
  });
}

const signedEnv = { TWILIO_AUTH_TOKEN: AUTH, APP_ENV: 'staging' } as NodeJS.ProcessEnv;

test.describe('STYL-467 delivery status ranking', () => {
  test('keeps delivered and does not walk a failure back to queued', () => {
    expect(shouldApplyDeliveryStatus(null, 'queued')).toBe(true);
    expect(shouldApplyDeliveryStatus('queued', 'sent')).toBe(true);
    expect(shouldApplyDeliveryStatus('sent', 'delivered')).toBe(true);
    expect(shouldApplyDeliveryStatus('sent', 'failed')).toBe(true);
    expect(shouldApplyDeliveryStatus('delivered', 'sent')).toBe(false);
    expect(shouldApplyDeliveryStatus('delivered', 'failed')).toBe(false);
    expect(shouldApplyDeliveryStatus('failed', 'queued')).toBe(false);
    expect(shouldApplyDeliveryStatus('undelivered', 'sent')).toBe(false);
  });
});

test.describe('STYL-467 Twilio reminder status callback', () => {
  const db = admin();
  const created: string[] = [];
  let staffId = '';
  let serviceId = '';

  test.beforeAll(async () => {
    const { data: staff } = await db.from('staff').select('id').eq('tenant_id', ACME).limit(1).maybeSingle();
    const { data: service } = await db.from('services').select('id').eq('tenant_id', ACME).limit(1).maybeSingle();
    staffId = staff?.id || '';
    serviceId = service?.id || '';
    expect(staffId).toBeTruthy();
    expect(serviceId).toBeTruthy();
  });

  test.afterEach(async () => {
    await db.from('appointment_reminders').delete().eq('tenant_id', ACME);
    if (created.length > 0) {
      await db.from('appointments').delete().in('id', created);
      created.length = 0;
    }
  });

  async function seedReminder(options: {
    sid: string;
    delivery?: string | null;
    status?: string;
    phone?: string;
  }) {
    const start = localTimeToUtc('2026-06-17', '14:30', TZ);
    const { data: appointment, error: appointmentError } = await db
      .from('appointments')
      .insert({
        tenant_id: ACME,
        staff_id: staffId,
        service_id: serviceId,
        customer_name: 'Status Callback',
        customer_email: `status-${options.sid}@example.test`,
        customer_phone: options.phone ?? CUSTOMER,
        start_time: start.toISOString(),
        end_time: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
        status: 'booked',
        is_blockout: false,
      })
      .select('id')
      .single();
    expect(appointmentError).toBeNull();
    created.push(appointment!.id);

    const { error } = await db.from('appointment_reminders').insert({
      tenant_id: ACME,
      appointment_id: appointment!.id,
      appointment_start_at_schedule: start.toISOString(),
      scheduled_for: new Date(start.getTime() - 24 * 60 * 60 * 1000).toISOString(),
      status: options.status ?? 'sent',
      twilio_message_sid: options.sid,
      twilio_delivery_status: options.delivery === undefined ? 'queued' : options.delivery,
      segments: 1,
    });
    expect(error).toBeNull();
    return appointment!.id;
  }

  async function rowFor(sid: string) {
    const { data, error } = await db
      .from('appointment_reminders')
      .select('status, twilio_delivery_status, error_code')
      .eq('twilio_message_sid', sid)
      .maybeSingle();
    expect(error).toBeNull();
    return data;
  }

  test('rejects a forged signature outside Playwright', async () => {
    const response = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: 'SM_forged', MessageStatus: 'delivered' }, 'forged'),
      { env: signedEnv, admin: db },
    );
    expect(response.status).toBe(403);
  });

  test('a valid signature stores delivered and keeps the reminder sent', async () => {
    const sid = 'SM_delivered';
    await seedReminder({ sid, delivery: 'sent' });
    const response = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: sid, MessageStatus: 'delivered' }),
      { env: signedEnv, admin: db },
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.matched).toBe(true);
    expect(body.applied).toBe(true);
    expect(body.optOutRecorded).toBe(false);
    const row = await rowFor(sid);
    expect(row?.twilio_delivery_status).toBe('delivered');
    expect(row?.status).toBe('sent');
  });

  test('does not replace delivered with an older queued callback', async () => {
    const sid = 'SM_no_downgrade';
    await seedReminder({ sid, delivery: 'delivered' });
    const response = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: sid, MessageStatus: 'queued' }),
      { env: signedEnv, admin: db },
    );
    const body = await response.json();
    expect(body.applied).toBe(false);
    const row = await rowFor(sid);
    expect(row?.twilio_delivery_status).toBe('delivered');
    expect(row?.status).toBe('sent');
  });

  test('stores queued and sent on the reminder', async () => {
    const queuedSid = 'SM_queued';
    await seedReminder({ sid: queuedSid, delivery: null, status: 'claimed' });
    await handleTwilioReminderStatus(signedRequest({ MessageSid: queuedSid, MessageStatus: 'queued' }), {
      env: signedEnv,
      admin: db,
    });
    const queued = await rowFor(queuedSid);
    expect(queued?.twilio_delivery_status).toBe('queued');
    expect(queued?.status).toBe('sent');

    const sentSid = 'SM_sent';
    await seedReminder({ sid: sentSid, delivery: 'queued' });
    await handleTwilioReminderStatus(signedRequest({ MessageSid: sentSid, MessageStatus: 'sent' }), {
      env: signedEnv,
      admin: db,
    });
    const sent = await rowFor(sentSid);
    expect(sent?.twilio_delivery_status).toBe('sent');
    expect(sent?.status).toBe('sent');
  });

  test('marks undelivered as failed and keeps the Twilio error code', async () => {
    const sid = 'SM_undelivered';
    await seedReminder({ sid });
    await handleTwilioReminderStatus(
      signedRequest({ MessageSid: sid, MessageStatus: 'undelivered', ErrorCode: '30008' }),
      { env: signedEnv, admin: db },
    );
    const row = await rowFor(sid);
    expect(row?.twilio_delivery_status).toBe('undelivered');
    expect(row?.status).toBe('failed');
    expect(row?.error_code).toBe('30008');
  });

  test('records 21610 through the opt-out helper when one is provided', async () => {
    const sid = 'SM_21610';
    await seedReminder({ sid });
    const calls: Array<{ tenantId: string; phone: string; reason: string }> = [];
    const response = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: sid, MessageStatus: 'failed', ErrorCode: '21610' }),
      {
        env: signedEnv,
        admin: db,
        recordSmsOptOut: async (tenantId, phone, reason) => {
          calls.push({ tenantId, phone, reason });
          return true;
        },
      },
    );
    const body = await response.json();
    expect(body.optOutRecorded).toBe(true);
    expect(calls).toEqual([{ tenantId: ACME, phone: CUSTOMER, reason: 'twilio_21610' }]);
    const row = await rowFor(sid);
    expect(row?.status).toBe('failed');
    expect(row?.error_code).toBe('21610');
    expect(row?.twilio_delivery_status).toBe('failed');
  });

  test('the opt-out stub records nothing for 21610', async () => {
    expect(await recordSmsOptOut(ACME, CUSTOMER, 'twilio_21610')).toBe(false);
    const sid = 'SM_21610_stub';
    await seedReminder({ sid });
    const response = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: sid, MessageStatus: 'failed', ErrorCode: '21610' }),
      { env: signedEnv, admin: db },
    );
    const body = await response.json();
    expect(body.optOutRecorded).toBe(false);
    const row = await rowFor(sid);
    expect(row?.status).toBe('failed');
    expect(row?.error_code).toBe('21610');
  });

  test('ignores statuses outside the reminder set and an unknown SID', async () => {
    const sid = 'SM_sending';
    await seedReminder({ sid, delivery: 'delivered' });
    const ignored = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: sid, MessageStatus: 'sending' }),
      { env: signedEnv, admin: db },
    );
    expect((await ignored.json()).matched).toBe(false);
    expect((await rowFor(sid))?.twilio_delivery_status).toBe('delivered');

    const missing = await handleTwilioReminderStatus(
      signedRequest({ MessageSid: 'SM_missing', MessageStatus: 'delivered' }),
      { env: signedEnv, admin: db },
    );
    expect(missing.status).toBe(200);
    expect((await missing.json()).matched).toBe(false);
  });

  test('rejects a delivery status outside the Twilio set', async () => {
    const start = localTimeToUtc('2026-06-17', '15:00', TZ);
    const { data: appointment, error: appointmentError } = await db
      .from('appointments')
      .insert({
        tenant_id: ACME,
        staff_id: staffId,
        service_id: serviceId,
        customer_name: 'Bad Status',
        customer_email: 'bad-status@example.test',
        customer_phone: CUSTOMER,
        start_time: start.toISOString(),
        end_time: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
        status: 'booked',
        is_blockout: false,
      })
      .select('id')
      .single();
    expect(appointmentError).toBeNull();
    created.push(appointment!.id);
    const { error } = await db.from('appointment_reminders').insert({
      tenant_id: ACME,
      appointment_id: appointment!.id,
      appointment_start_at_schedule: start.toISOString(),
      scheduled_for: new Date(start.getTime() - 24 * 60 * 60 * 1000).toISOString(),
      status: 'sent',
      twilio_message_sid: 'SM_bad_status',
      twilio_delivery_status: 'sending',
    });
    expect(error).not.toBeNull();
  });

  test('HTTP callback updates the reminder while Playwright bypasses the signature', async ({ request }) => {
    const sid = 'SM_http_delivered';
    await seedReminder({ sid, delivery: 'queued' });
    const response = await request.post('/api/webhooks/twilio/status', {
      form: { MessageSid: sid, MessageStatus: 'delivered' },
    });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.matched).toBe(true);
    expect(body.deliveryStatus).toBe('delivered');
    const row = await rowFor(sid);
    expect(row?.twilio_delivery_status).toBe('delivered');
    expect(row?.status).toBe('sent');
  });
});
