import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { localTimeToUtc, utcToLocalParts } from '../src/lib/calendar/availability';
import { isSmsOptedOut, recordSmsOptOut } from '../src/lib/sms/sms-opt-out';
import { smsRemindersEnabled } from '../src/lib/sms-reminders/kill-switch';
import { runSmsReminderSweep, type ReminderSendInput } from '../src/lib/sms-reminders/sweep';
import { normaliseUkMobile } from '../src/lib/sms-reminders/uk-mobile';

const TZ = 'Europe/London';
const ACME = '10000000-0000-0000-0000-000000000001';
const FROM = '+447700900101';
const CUSTOMER = '+447700900250';
const NOW = localTimeToUtc('2026-06-16', '12:00', TZ);

type SendCall = ReminderSendInput;

function admin(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL!;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe('UK mobile normalisation', () => {
  test.beforeEach(async () => {
    await admin().from('sms_opt_outs').delete().eq('tenant_id', ACME);
  });

  test('accepts +44 and 07 mobiles and rejects landlines', () => {
    expect(normaliseUkMobile('+44 7700 900250')).toBe(CUSTOMER);
    expect(normaliseUkMobile('07700900250')).toBe(CUSTOMER);
    expect(normaliseUkMobile('00447700900250')).toBe(CUSTOMER);
    expect(normaliseUkMobile('02079460123')).toBeNull();
    expect(normaliseUkMobile('+442079460123')).toBeNull();
    expect(normaliseUkMobile('')).toBeNull();
  });

  test('kill switch is on only for the exact string true', () => {
    expect(smsRemindersEnabled({ SMS_REMINDERS_ENABLED: 'true' } as NodeJS.ProcessEnv)).toBe(true);
    expect(smsRemindersEnabled({ SMS_REMINDERS_ENABLED: 'false' } as NodeJS.ProcessEnv)).toBe(false);
    expect(smsRemindersEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(smsRemindersEnabled({ SMS_REMINDERS_ENABLED: 'TRUE' } as NodeJS.ProcessEnv)).toBe(false);
  });

  test('opt-out stub allows sends and does not record 21610', async () => {
    expect(await isSmsOptedOut(ACME, CUSTOMER)).toBe(false);
    expect(await recordSmsOptOut(ACME, CUSTOMER, 'twilio_21610')).toBe(false);
  });
});

test.describe('STYL-466 reminder sweep', () => {
  const db = admin();
  const created: string[] = [];
  let saved: {
    twilio_mobile_number: string | null;
    sms_reminders_enabled: boolean | null;
    sms_reminder_timing: string | null;
    company_name: string | null;
    trading_address_phone: string | null;
    business_category_name: string | null;
  } | null = null;
  let staffId = '';
  let serviceId = '';

  test.beforeAll(async () => {
    const { data: tenant } = await db
      .from('tenants')
      .select(
        'twilio_mobile_number, sms_reminders_enabled, sms_reminder_timing, company_name, trading_address_phone, business_category_name',
      )
      .eq('id', ACME)
      .single();
    saved = tenant;
    const { data: staff } = await db.from('staff').select('id').eq('tenant_id', ACME).limit(1).maybeSingle();
    const { data: service } = await db.from('services').select('id').eq('tenant_id', ACME).limit(1).maybeSingle();
    staffId = staff?.id || '';
    serviceId = service?.id || '';
    expect(staffId).toBeTruthy();
    expect(serviceId).toBeTruthy();
  });

  test.afterAll(async () => {
    if (!saved) return;
    await db.from('tenants').update(saved).eq('id', ACME);
  });

  test.beforeEach(async () => {
    await db.from('sms_opt_outs').delete().eq('tenant_id', ACME);
    await db.from('appointment_reminders').delete().eq('tenant_id', ACME);
    await db
      .from('tenants')
      .update({
        sms_reminders_enabled: true,
        sms_reminder_timing: '24h',
        twilio_mobile_number: FROM,
        company_name: 'Acme Corp',
        trading_address_phone: '02079460123',
        business_category_name: 'Hair salon',
      })
      .eq('id', ACME);
  });

  test.afterEach(async () => {
    await db.from('appointment_reminders').delete().eq('tenant_id', ACME);
    if (created.length > 0) {
      await db.from('appointments').delete().in('id', created);
      created.length = 0;
    }
  });

  async function seedAppointment(options: {
    start: Date;
    createdAt?: Date;
    phone?: string | null;
    status?: string;
    blockout?: boolean;
  }) {
    const { data, error } = await db
      .from('appointments')
      .insert({
        tenant_id: ACME,
        staff_id: staffId,
        service_id: serviceId,
        customer_name: 'Reminder Sweep',
        customer_email: `reminder-sweep-${Date.now()}-${created.length}@example.test`,
        customer_phone: options.phone === undefined ? CUSTOMER : options.phone,
        start_time: options.start.toISOString(),
        end_time: new Date(options.start.getTime() + 60 * 60 * 1000).toISOString(),
        status: options.status ?? 'booked',
        is_blockout: options.blockout ?? false,
        created_at: (options.createdAt ?? new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000)).toISOString(),
      })
      .select('id, start_time')
      .single();
    expect(error).toBeNull();
    created.push(data!.id);
    return data!;
  }

  async function seedPending(appointmentId: string, start: string, scheduledFor: Date) {
    const { error } = await db.from('appointment_reminders').insert({
      tenant_id: ACME,
      appointment_id: appointmentId,
      appointment_start_at_schedule: start,
      scheduled_for: scheduledFor.toISOString(),
      status: 'pending',
    });
    expect(error).toBeNull();
  }

  function deps(extra: {
    sendSms?: (input: ReminderSendInput) => Promise<{ success: boolean; messageSid?: string; segments?: number; allowanceBlocked?: boolean }>;
    now?: Date;
    env?: NodeJS.ProcessEnv;
    isSmsOptedOut?: (tenantId: string, phoneE164: string) => Promise<boolean>;
    checkAllowance?: (tenantId: string, segments: number) => Promise<{ allowed: boolean; gateReason?: string }>;
  } = {}) {
    return {
      now: () => extra.now ?? NOW,
      env: extra.env ?? ({ ...process.env, SMS_REMINDERS_ENABLED: 'true', APP_URL: 'https://staging.styleflo.ai' } as NodeJS.ProcessEnv),
      admin: db,
      onlyTenantId: ACME,
      sendSms: extra.sendSms,
      isSmsOptedOut: extra.isSmsOptedOut,
      checkAllowance:
        extra.checkAllowance ?? (async () => ({ allowed: true, gateReason: 'under_allowance' })),
    };
  }

  test('sends a due reminder once, records the SID, and a second sweep sends nothing', async () => {
    const calls: SendCall[] = [];
    const start = new Date(NOW.getTime() + 20 * 60 * 60 * 1000);
    await seedAppointment({ start });
    const sendSms = async (input: ReminderSendInput) => {
      calls.push(input);
      return { success: true, messageSid: 'SM_once', segments: 1 };
    };

    const first = await runSmsReminderSweep(deps({ sendSms }));
    expect(first.enabled).toBe(true);
    expect(first.sent).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].from).toBe(FROM);
    expect(calls[0].to).toBe(CUSTOMER);
    expect(calls[0].body).toContain('Acme Corp');
    const when = utcToLocalParts(start, TZ);
    expect(when.timeStr).toBe('08:00');
    expect(calls[0].body).toContain(when.timeStr);
    expect(calls[0].body).toContain(when.displayDate);
    expect(calls[0].body).not.toMatch(/\breply\s+cancel\b/i);
    expect(calls[0].statusCallback).toBe('https://staging.styleflo.ai/api/webhooks/twilio/status');

    const { data: row } = await db
      .from('appointment_reminders')
      .select('status, twilio_message_sid, segments')
      .eq('tenant_id', ACME)
      .eq('status', 'sent')
      .maybeSingle();
    expect(row?.twilio_message_sid).toBe('SM_once');
    expect(row?.segments).toBe(1);

    const second = await runSmsReminderSweep(deps({ sendSms }));
    expect(second.sent).toBe(0);
    expect(calls).toHaveLength(1);
  });

  test('two overlapping sweeps claim the row once', async () => {
    const start = new Date(NOW.getTime() + 20 * 60 * 60 * 1000);
    const appointment = await seedAppointment({ start });
    const scheduledFor = new Date(new Date(appointment.start_time).getTime() - 24 * 60 * 60 * 1000);
    await seedPending(appointment.id, appointment.start_time, scheduledFor);

    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sendSms = async () => {
      started += 1;
      await gate;
      return { success: true, messageSid: 'SM_race', segments: 1 };
    };

    const first = runSmsReminderSweep(deps({ sendSms }));
    const second = runSmsReminderSweep(deps({ sendSms }));
    try {
      await expect.poll(() => started, { timeout: 15000 }).toBe(1);
      release();
      const [a, b] = await Promise.all([first, second]);
      expect(started).toBe(1);
      expect(a.sent + b.sent).toBe(1);
    } finally {
      release();
    }
  });

  test('skips a cancelled booking', async () => {
    const calls: SendCall[] = [];
    const start = new Date(NOW.getTime() + 20 * 60 * 60 * 1000);
    const appointment = await seedAppointment({ start, status: 'cancelled' });
    await seedPending(appointment.id, appointment.start_time, new Date(NOW.getTime() - 60 * 60 * 1000));
    const result = await runSmsReminderSweep(
      deps({
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_no', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.cancelled).toBe(1);
    const { data } = await db
      .from('appointment_reminders')
      .select('status, skip_reason')
      .eq('appointment_id', appointment.id)
      .maybeSingle();
    expect(data?.status).toBe('skipped');
    expect(data?.skip_reason).toBe('cancelled');
  });

  test('skips a moved booking and does not send the old time', async () => {
    const calls: SendCall[] = [];
    const newStart = new Date(NOW.getTime() + 48 * 60 * 60 * 1000);
    const oldStart = new Date(NOW.getTime() + 10 * 60 * 60 * 1000);
    const appointment = await seedAppointment({ start: newStart });
    await seedPending(appointment.id, oldStart.toISOString(), new Date(NOW.getTime() - 60 * 60 * 1000));
    const result = await runSmsReminderSweep(
      deps({
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_moved', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.moved).toBe(1);
    const { data } = await db
      .from('appointment_reminders')
      .select('status, skip_reason, appointment_start_at_schedule')
      .eq('appointment_id', appointment.id);
    const skipped = (data || []).find((row) => row.skip_reason === 'moved');
    expect(skipped?.status).toBe('skipped');
    const replacement = (data || []).find((row) => row.status === 'pending');
    expect(replacement).toBeTruthy();
    expect(new Date(replacement!.appointment_start_at_schedule).getTime()).toBe(new Date(appointment.start_time).getTime());
  });

  test('books inside the 24h window get no send', async () => {
    const calls: SendCall[] = [];
    const start = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
    const appointment = await seedAppointment({ start, createdAt: NOW });
    const result = await runSmsReminderSweep(
      deps({
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_early', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.sent).toBe(0);
    const { data } = await db
      .from('appointment_reminders')
      .select('status, skip_reason')
      .eq('appointment_id', appointment.id)
      .maybeSingle();
    expect(data?.status).toBe('skipped');
    expect(data?.skip_reason).toBe('booked_inside_window');
  });

  test('skips a due reminder during UK quiet hours', async () => {
    const calls: SendCall[] = [];
    const quietNow = localTimeToUtc('2026-06-16', '22:00', TZ);
    const start = localTimeToUtc('2026-06-17', '14:00', TZ);
    const appointment = await seedAppointment({ start, createdAt: localTimeToUtc('2026-06-01', '10:00', TZ) });
    await seedPending(appointment.id, appointment.start_time, localTimeToUtc('2026-06-16', '20:59', TZ));
    const result = await runSmsReminderSweep(
      deps({
        now: quietNow,
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_quiet', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.quiet_hours).toBe(1);
  });

  test('skips an opted-out customer', async () => {
    const calls: SendCall[] = [];
    await seedAppointment({ start: new Date(NOW.getTime() + 20 * 60 * 60 * 1000) });
    const result = await runSmsReminderSweep(
      deps({
        isSmsOptedOut: async () => true,
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_opt', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.opted_out).toBe(1);
  });

  test('skips when no texts are left', async () => {
    const calls: SendCall[] = [];
    await seedAppointment({ start: new Date(NOW.getTime() + 20 * 60 * 60 * 1000) });
    const result = await runSmsReminderSweep(
      deps({
        checkAllowance: async () => ({ allowed: false, gateReason: 'no_texts_left' }),
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_allow', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.no_texts_left).toBe(1);
  });

  test('skips when the tenant has no StyleFlo number', async () => {
    const calls: SendCall[] = [];
    await seedAppointment({ start: new Date(NOW.getTime() + 20 * 60 * 60 * 1000) });
    await db.from('tenants').update({ twilio_mobile_number: null }).eq('id', ACME);
    const result = await runSmsReminderSweep(
      deps({
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_nonumber', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.no_styleflo_number).toBe(1);
  });

  test('skips a landline', async () => {
    const calls: SendCall[] = [];
    await seedAppointment({
      start: new Date(NOW.getTime() + 20 * 60 * 60 * 1000),
      phone: '02079460000',
    });
    const result = await runSmsReminderSweep(
      deps({
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_landline', segments: 1 };
        },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(result.reasons.no_mobile).toBe(1);
  });

  test('does nothing when the kill switch is off', async () => {
    const calls: SendCall[] = [];
    const start = new Date(NOW.getTime() + 20 * 60 * 60 * 1000);
    const appointment = await seedAppointment({ start });
    await seedPending(appointment.id, appointment.start_time, new Date(NOW.getTime() - 60 * 60 * 1000));
    const result = await runSmsReminderSweep(
      deps({
        env: { ...process.env, SMS_REMINDERS_ENABLED: 'false' } as NodeJS.ProcessEnv,
        sendSms: async (input) => {
          calls.push(input);
          return { success: true, messageSid: 'SM_off', segments: 1 };
        },
      }),
    );
    expect(result.enabled).toBe(false);
    expect(result.sent).toBe(0);
    expect(calls).toHaveLength(0);
    const { data } = await db
      .from('appointment_reminders')
      .select('status')
      .eq('appointment_id', appointment.id)
      .maybeSingle();
    expect(data?.status).toBe('pending');
  });

  test('HTTP sweep requires the cron secret and stays idle while the kill switch is off', async ({ request }) => {
    const denied = await request.post('/api/reminders/sweep');
    expect(denied.status()).toBe(401);

    const cron = process.env.CRON_SECRET || 'mock_cron_secret_for_local_testing';
    const wrong = await request.post('/api/reminders/sweep', {
      headers: { Authorization: 'Bearer not-the-secret' },
    });
    expect(wrong.status()).toBe(401);

    const allowed = await request.post('/api/reminders/sweep', {
      headers: { Authorization: `Bearer ${cron}` },
    });
    expect(allowed.status()).toBe(200);
    const body = await allowed.json();
    expect(body.enabled).toBe(false);
    expect(body.sent).toBe(0);
  });
});
