import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { createTestUser, type TestUserSession } from './test-auth-helper';
import { computeReminderScheduledSendTime } from '../src/lib/sms-reminders/schedule-send-time';
import { localTimeToUtc } from '../src/lib/calendar/availability';

const ACME = '10000000-0000-0000-0000-000000000001';
const GLOBEX = '10000000-0000-0000-0000-000000000002';
const DRAMA_MOBILE = '+447700900101';

function admin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL!;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function ownerHeaders(session: TestUserSession) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.token}`,
  };
}

test.describe('STYL-464 SMS reminder settings and data model', () => {
  let acmeOwner: TestUserSession;
  let globexOwner: TestUserSession;
  let savedAcmeMobile: string | null = null;
  let savedAcmeEnabled: boolean | null = null;
  let savedAcmeTiming: string | null = null;

  test.beforeAll(async () => {
    acmeOwner = await createTestUser({ tenantId: ACME, role: 'owner' });
    globexOwner = await createTestUser({ tenantId: GLOBEX, role: 'owner' });
    const db = admin();
    const { data } = await db
      .from('tenants')
      .select('twilio_mobile_number, sms_reminders_enabled, sms_reminder_timing')
      .eq('id', ACME)
      .maybeSingle();
    savedAcmeMobile = data?.twilio_mobile_number ?? null;
    savedAcmeEnabled = data?.sms_reminders_enabled ?? null;
    savedAcmeTiming = data?.sms_reminder_timing ?? null;
    await db.from('tenants').update({ twilio_mobile_number: DRAMA_MOBILE }).eq('id', ACME);
  });

  test.afterAll(async () => {
    const db = admin();
    await db
      .from('tenants')
      .update({
        twilio_mobile_number: savedAcmeMobile,
        sms_reminders_enabled: savedAcmeEnabled ?? true,
        sms_reminder_timing: savedAcmeTiming ?? '24h',
      })
      .eq('id', ACME);
    await acmeOwner?.cleanup();
    await globexOwner?.cleanup();
  });

  test('PATCH saves timing and enabled flag for a tenant with a mobile number', async ({ request }) => {
    const res = await request.patch('/api/tenants/settings', {
      headers: ownerHeaders(acmeOwner),
      data: {
        tenantId: ACME,
        sms_reminders_enabled: true,
        sms_reminder_timing: 'morning_of',
      },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.tenant.sms_reminders_enabled).toBe(true);
    expect(body.tenant.sms_reminder_timing).toBe('morning_of');
  });

  test('PATCH rejects enabling reminders without a StyleFlo mobile number', async ({ request }) => {
    const res = await request.patch('/api/tenants/settings', {
      headers: ownerHeaders(globexOwner),
      data: {
        tenantId: GLOBEX,
        sms_reminders_enabled: true,
      },
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(String(body.error)).toContain('mobile number');
  });

  test('appointment_reminders enforces idempotency on appointment and start time', async () => {
    const db = admin();
    const appointmentStart = localTimeToUtc('2026-12-20', '11:00', 'Europe/London');
    const schedule = computeReminderScheduledSendTime({
      appointmentStart,
      timing: '24h',
    });
    expect(schedule.ok).toBe(true);
    if (!schedule.ok) return;

    const { data: staff } = await db.from('staff').select('id').eq('tenant_id', ACME).limit(1).maybeSingle();
    const { data: service } = await db.from('services').select('id').eq('tenant_id', ACME).limit(1).maybeSingle();
    expect(staff?.id).toBeTruthy();
    expect(service?.id).toBeTruthy();

    const { data: appointment, error: apptError } = await db
      .from('appointments')
      .insert({
        tenant_id: ACME,
        staff_id: staff!.id,
        service_id: service!.id,
        customer_name: 'Reminder Test',
        customer_email: 'reminder-test@example.com',
        customer_phone: '+447700900200',
        start_time: appointmentStart.toISOString(),
        end_time: new Date(appointmentStart.getTime() + 60 * 60 * 1000).toISOString(),
        status: 'booked',
      })
      .select('id')
      .single();
    expect(apptError).toBeNull();

    const row = {
      tenant_id: ACME,
      appointment_id: appointment!.id,
      appointment_start_at_schedule: appointmentStart.toISOString(),
      scheduled_for: schedule.scheduledFor.toISOString(),
      status: 'pending',
    };

    const first = await db.from('appointment_reminders').insert(row).select('id').single();
    expect(first.error).toBeNull();

    const duplicate = await db.from('appointment_reminders').insert(row);
    expect(duplicate.error).toBeTruthy();

    await db.from('appointment_reminders').delete().eq('appointment_id', appointment!.id);
    await db.from('appointments').delete().eq('id', appointment!.id);
  });

  test('TelephonyView includes in-app SMS reminder settings copy', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/dashboard-views/SmsRemindersSettingsCard.tsx'),
      'utf-8',
    );
    expect(source).toContain('SMS appointment reminders');
    expect(source).toContain('21:00 to 08:00');
    expect(source).not.toContain('window.parent.location');
  });
});