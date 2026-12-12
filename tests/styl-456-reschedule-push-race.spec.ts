import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import path from 'path';
import dotenv from 'dotenv';
import { randomUUID } from 'crypto';
import {
  applyExternalEventStateToAppointment,
} from '../src/lib/booking/appointment-calendar-sync';
import { issueManageToken } from '../src/lib/booking/manage-token';
import { APPOINTMENT_STATUS_BOOKED } from '../src/lib/booking/appointment-status';
import { nextUkWeekdayDate, ukSlotUtcIso } from './helpers/uk-future-weekday';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const seedTenantId = '10000000-0000-0000-0000-000000000001';
const seedStaffId = '30000000-0000-0000-0000-000000000003';
const seedServiceId = '40000000-0000-0000-0000-000000000001';

test.describe('STYL-456 reschedule vs calendar push race', () => {
  const googleChannelId = randomUUID();
  const googleToken = randomUUID();
  let oldGoogleEventId = '';
  let appointmentId = '';

  test.beforeAll(async () => {
    process.env.PLAYWRIGHT_TEST = 'true';
    await admin.from('tenant_integrations').upsert(
      {
        tenant_id: seedTenantId,
        provider: 'google_calendar',
        refresh_token: 'mock_google_refresh_token',
      },
      { onConflict: 'tenant_id,provider' },
    );
    const expires = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString();
    await admin.from('calendar_push_subscriptions').delete().eq('tenant_id', seedTenantId);
    await admin.from('calendar_push_subscriptions').insert({
      tenant_id: seedTenantId,
      provider: 'google',
      calendar_id: 'primary',
      channel_id: googleChannelId,
      resource_id: 'res-styl456',
      verification_token: googleToken,
      expires_at: expires,
    });
  });

  test.beforeEach(async () => {
    await admin.from('booking_audit_log').delete().eq('customer_email', 'styl456-race@test.example');
    await admin.from('appointment_manage_tokens').delete().neq('id', '00000000-0000-0000-0000-000000000000');
    await admin.from('appointments').delete().eq('tenant_id', seedTenantId);

    oldGoogleEventId = `g-old-${randomUUID()}`;
    const bookDate = nextUkWeekdayDate();
    const startIso = ukSlotUtcIso(bookDate, '10:00');
    const endIso = ukSlotUtcIso(bookDate, '10:30');

    const { data: appt } = await admin
      .from('appointments')
      .insert({
        tenant_id: seedTenantId,
        staff_id: seedStaffId,
        service_id: seedServiceId,
        customer_name: 'Race Customer',
        customer_email: 'styl456-race@test.example',
        customer_phone: '07700900111',
        start_time: startIso,
        end_time: endIso,
        status: APPOINTMENT_STATUS_BOOKED,
        google_event_id: oldGoogleEventId,
      })
      .select('id')
      .single();
    appointmentId = appt!.id;
  });

  async function postOldEventCancelledPush(request: Parameters<typeof test>[0]['request']) {
    return request.post('/api/webhooks/calendar/google', {
      headers: {
        'x-goog-channel-id': googleChannelId,
        'x-goog-channel-token': googleToken,
        'x-goog-resource-state': 'exists',
        'Content-Type': 'application/json',
      },
      data: {
        mockEventPayloads: [{ eventId: oldGoogleEventId, state: { kind: 'cancelled' } }],
      },
    });
  }

  test('(a) stale cancelled push for old event id after row repointed stays booked', async () => {
    const newGoogleEventId = `g-new-${randomUUID()}`;
    const bookDate = nextUkWeekdayDate();
    const newStartIso = ukSlotUtcIso(bookDate, '15:00');
    const newEndIso = ukSlotUtcIso(bookDate, '15:30');

    await admin
      .from('appointments')
      .update({
        start_time: newStartIso,
        end_time: newEndIso,
        google_event_id: newGoogleEventId,
        status: APPOINTMENT_STATUS_BOOKED,
      })
      .eq('id', appointmentId);

    const staleRow = {
      id: appointmentId,
      staff_id: seedStaffId,
      start_time: ukSlotUtcIso(bookDate, '10:00'),
      end_time: ukSlotUtcIso(bookDate, '10:30'),
      status: APPOINTMENT_STATUS_BOOKED,
      google_event_id: oldGoogleEventId,
    };

    await applyExternalEventStateToAppointment({
      admin,
      tenantId: seedTenantId,
      row: staleRow,
      state: { kind: 'cancelled' },
    });

    const { data: row } = await admin
      .from('appointments')
      .select('status, start_time, end_time, google_event_id')
      .eq('id', appointmentId)
      .single();
    expect(row?.status).toBe(APPOINTMENT_STATUS_BOOKED);
    expect(row?.google_event_id).toBe(newGoogleEventId);
    expect(new Date(row!.start_time).toISOString()).toBe(newStartIso);
  });

  test('(a) webhook cancel for old event after DB repoint leaves booked', async ({ request }) => {
    const bookDate = nextUkWeekdayDate();
    const newStartIso = ukSlotUtcIso(bookDate, '13:00');
    const newEndIso = ukSlotUtcIso(bookDate, '13:30');
    const newGoogleEventId = `g-new-${randomUUID()}`;

    await admin
      .from('appointments')
      .update({
        start_time: newStartIso,
        end_time: newEndIso,
        google_event_id: newGoogleEventId,
        status: APPOINTMENT_STATUS_BOOKED,
      })
      .eq('id', appointmentId);

    const pushRes = await postOldEventCancelledPush(request);
    expect(pushRes.status()).toBe(200);

    const { data: row } = await admin
      .from('appointments')
      .select('status, start_time, google_event_id')
      .eq('id', appointmentId)
      .single();
    expect(row?.status).toBe(APPOINTMENT_STATUS_BOOKED);
    expect(row?.google_event_id).toBe(newGoogleEventId);
  });

  test('(b) cancel push for old event id after reschedule completes does not cancel booking', async ({ request }) => {
    const bookDate = nextUkWeekdayDate();
    const newStartIso = ukSlotUtcIso(bookDate, '16:00');
    const newEndIso = ukSlotUtcIso(bookDate, '16:30');
    const issued = await issueManageToken(appointmentId);

    const rescheduleRes = await request.post(
      `/api/public/bookings/manage/${encodeURIComponent(issued.rawToken)}`,
      {
        data: {
          action: 'reschedule',
          startTime: newStartIso,
          endTime: newEndIso,
        },
      },
    );
    expect(rescheduleRes.ok()).toBeTruthy();

    const pushRes = await postOldEventCancelledPush(request);
    expect(pushRes.status()).toBe(200);

    const { data: row } = await admin
      .from('appointments')
      .select('status, google_event_id, start_time')
      .eq('id', appointmentId)
      .single();
    expect(row?.status).toBe(APPOINTMENT_STATUS_BOOKED);
    expect(row?.google_event_id).not.toBe(oldGoogleEventId);

    const manageGet = await request.get(
      `/api/public/bookings/manage/${encodeURIComponent(issued.rawToken)}`,
    );
    const body = await manageGet.json();
    expect(body.appointment.status).toBe(APPOINTMENT_STATUS_BOOKED);

    const { data: audits } = await admin
      .from('booking_audit_log')
      .select('reason, outcome')
      .eq('customer_email', 'styl456-race@test.example')
      .order('created_at', { ascending: true });
    expect(audits?.some((a) => a.reason === 'customer_reschedule' && a.outcome === 'accepted')).toBe(true);
  });
});