import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createTestUser, type TestUserSession } from './test-auth-helper';
import { buildSmsReminderDashboardStats } from '../src/lib/sms-reminders/dashboard-summary';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const PASSWORD = 'Password123!';

const SALON = 'e4700000-0000-4000-8000-00000000470a';
const OTHER = 'e4700000-0000-4000-8000-00000000470b';
const MOBILE = '+447700900470';

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function daysAhead(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

// CI retrigger: the misc shard was SIGTERM'd (exit 143) with no failing assertion.
test.describe('STYL-470 SMS reminders dashboard card', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let owner: TestUserSession;
  let otherOwner: TestUserSession;
  let ownerEmail = '';

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    await admin.from('tenants').delete().eq('id', SALON);
    await admin.from('tenants').delete().eq('id', OTHER);

    const { error: salonError } = await admin.from('tenants').insert({
      id: SALON,
      tenant_id: SALON,
      company_name: 'Reminder Dashboard Salon',
      slug: 'reminder-dashboard-470a',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
      has_mobile: true,
      twilio_mobile_number: MOBILE,
      sms_reminders_enabled: true,
      sms_reminder_timing: 'morning_of',
    });
    expect(salonError).toBeNull();

    const { error: otherError } = await admin.from('tenants').insert({
      id: OTHER,
      tenant_id: OTHER,
      company_name: 'No Mobile Salon',
      slug: 'reminder-dashboard-470b',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
      has_mobile: false,
      twilio_mobile_number: null,
      sms_reminders_enabled: false,
      sms_reminder_timing: '24h',
    });
    expect(otherError).toBeNull();

    const { data: staff, error: staffError } = await admin
      .from('staff')
      .insert({ tenant_id: SALON, name: 'Alex Stylist', email: 'alex-stylist-470@test.styleflo.ai' })
      .select('id')
      .single();
    expect(staffError).toBeNull();

    const { data: service, error: serviceError } = await admin
      .from('services')
      .insert({ tenant_id: SALON, name: 'Cut', duration_minutes: 45, price: 30 })
      .select('id')
      .single();
    expect(serviceError).toBeNull();

    const { data: otherStaff } = await admin
      .from('staff')
      .insert({ tenant_id: OTHER, name: 'Other Stylist', email: 'other-stylist-470@test.styleflo.ai' })
      .select('id')
      .single();
    const { data: otherService } = await admin
      .from('services')
      .insert({ tenant_id: OTHER, name: 'Colour', duration_minutes: 60, price: 40 })
      .select('id')
      .single();

    const bookings = [
      { name: 'Sam Sent', email: 'sam-sent-470@test.styleflo.ai', start: daysAgo(1) },
      { name: 'Pat Opted Out', email: 'pat-optout-470@test.styleflo.ai', start: daysAgo(2) },
      { name: 'Fail Case', email: 'fail-case-470@test.styleflo.ai', start: daysAgo(3) },
      { name: 'Quiet Hours', email: 'quiet-hours-470@test.styleflo.ai', start: daysAgo(10) },
      { name: 'Out Of Texts', email: 'out-of-texts-470@test.styleflo.ai', start: daysAgo(20) },
      { name: 'Old Skip', email: 'old-skip-470@test.styleflo.ai', start: daysAgo(40) },
      { name: 'Alex Pending', email: 'alex-pending-470@test.styleflo.ai', start: daysAhead(2) },
      { name: 'Later Pending', email: 'later-pending-470@test.styleflo.ai', start: daysAhead(4) },
    ];

    const appointmentIds: Record<string, string> = {};
    for (const booking of bookings) {
      const { data: appointment, error } = await admin
        .from('appointments')
        .insert({
          tenant_id: SALON,
          staff_id: staff!.id,
          service_id: service!.id,
          customer_name: booking.name,
          customer_email: booking.email,
          customer_phone: '+447700900111',
          start_time: booking.start,
          end_time: new Date(Date.parse(booking.start) + 45 * 60 * 1000).toISOString(),
          status: 'booked',
        })
        .select('id')
        .single();
      expect(error).toBeNull();
      appointmentIds[booking.name] = appointment!.id;
    }

    const { data: otherAppointment } = await admin
      .from('appointments')
      .insert({
        tenant_id: OTHER,
        staff_id: otherStaff!.id,
        service_id: otherService!.id,
        customer_name: 'Other Salon Customer',
        customer_email: 'other-salon-470@test.styleflo.ai',
        customer_phone: '+447700900222',
        start_time: daysAhead(1),
        end_time: daysAhead(1),
        status: 'booked',
      })
      .select('id')
      .single();

    const reminderRows = [
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Sam Sent'],
        appointment_start_at_schedule: daysAgo(1),
        scheduled_for: daysAgo(1),
        status: 'sent',
        sent_at: daysAgo(1),
        created_at: daysAgo(1),
        updated_at: daysAgo(1),
        segments: 1,
        twilio_message_sid: 'SM_test_470_sent',
        twilio_delivery_status: 'delivered',
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Pat Opted Out'],
        appointment_start_at_schedule: daysAgo(2),
        scheduled_for: daysAgo(2),
        status: 'skipped',
        skip_reason: 'opted_out',
        created_at: daysAgo(2),
        updated_at: daysAgo(2),
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Fail Case'],
        appointment_start_at_schedule: daysAgo(3),
        scheduled_for: daysAgo(3),
        status: 'failed',
        created_at: daysAgo(3),
        updated_at: daysAgo(3),
        error_code: '30008',
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Quiet Hours'],
        appointment_start_at_schedule: daysAgo(10),
        scheduled_for: daysAgo(10),
        status: 'skipped',
        skip_reason: 'quiet_hours',
        created_at: daysAgo(10),
        updated_at: daysAgo(10),
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Out Of Texts'],
        appointment_start_at_schedule: daysAgo(20),
        scheduled_for: daysAgo(20),
        status: 'skipped',
        skip_reason: 'no_texts_left',
        created_at: daysAgo(20),
        updated_at: daysAgo(20),
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Old Skip'],
        appointment_start_at_schedule: daysAgo(40),
        scheduled_for: daysAgo(40),
        status: 'skipped',
        skip_reason: 'quiet_hours',
        updated_at: daysAgo(40),
        created_at: daysAgo(40),
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Alex Pending'],
        appointment_start_at_schedule: daysAhead(2),
        scheduled_for: daysAhead(1),
        status: 'pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        tenant_id: SALON,
        appointment_id: appointmentIds['Later Pending'],
        appointment_start_at_schedule: daysAhead(4),
        scheduled_for: daysAhead(3),
        status: 'pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        tenant_id: OTHER,
        appointment_id: otherAppointment!.id,
        appointment_start_at_schedule: daysAhead(1),
        scheduled_for: daysAhead(1),
        status: 'pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const { error: reminderError } = await admin.from('appointment_reminders').insert(reminderRows);
    expect(reminderError).toBeNull();

    const now = new Date().toISOString();
    const monthEnd = new Date();
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    monthEnd.setUTCHours(23, 59, 59, 999);
    const packEnd = new Date();
    packEnd.setMonth(packEnd.getMonth() + 2);

    const { error: ledgerError } = await admin.from('usage_ledger').insert([
      {
        tenant_id: SALON,
        feature_id: 'sms_messages',
        quantity: 100,
        usage_type: 'allocation',
        sector_tag: 'invoice_addon:styl470:mobile_addon:sms_messages',
        billing_period_start: now,
        expires_at: monthEnd.toISOString(),
        recorded_at: now,
      },
      {
        tenant_id: SALON,
        feature_id: 'sms_messages',
        quantity: 20,
        usage_type: 'allocation',
        sector_tag: 'one_off:styl470:sms_pack',
        billing_period_start: now,
        expires_at: packEnd.toISOString(),
        recorded_at: now,
      },
      {
        tenant_id: SALON,
        feature_id: 'sms_messages',
        quantity: 120,
        usage_type: 'consumption',
        sector_tag: 'sms_outbound',
        recorded_at: now,
      },
    ]);
    expect(ledgerError).toBeNull();

    owner = await createTestUser({ tenantId: SALON, role: 'owner' });
    otherOwner = await createTestUser({ tenantId: OTHER, role: 'owner' });
    const { data: ownerUser } = await admin.auth.admin.getUserById(owner.user.id);
    ownerEmail = ownerUser.user?.email || '';
    expect(ownerEmail).toContain('@');
  });

  test.afterAll(async () => {
    await owner?.cleanup();
    await otherOwner?.cleanup();
    if (admin) {
      await admin.from('usage_ledger').delete().in('tenant_id', [SALON, OTHER]);
      await admin.from('appointment_reminders').delete().in('tenant_id', [SALON, OTHER]);
      await admin.from('appointments').delete().in('tenant_id', [SALON, OTHER]);
      await admin.from('staff').delete().in('tenant_id', [SALON, OTHER]);
      await admin.from('services').delete().in('tenant_id', [SALON, OTHER]);
      await admin.from('profiles').delete().in('tenant_id', [SALON, OTHER]);
      await admin.from('tenants').delete().in('id', [SALON, OTHER]);
    }
  });

  test('counts sent, skipped and failed reminders and hides another salon', () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const stats = buildSmsReminderDashboardStats([
      {
        id: '1',
        status: 'sent',
        scheduled_for: '2026-12-10T12:00:00.000Z',
        sent_at: '2026-12-10T12:00:00.000Z',
        created_at: '2026-12-10T12:00:00.000Z',
        customer_name: 'Sam Sent',
      },
      {
        id: '2',
        status: 'skipped',
        skip_reason: 'opted_out',
        scheduled_for: '2026-12-09T12:00:00.000Z',
        updated_at: '2026-12-09T12:00:00.000Z',
        created_at: '2026-12-09T12:00:00.000Z',
      },
      {
        id: '3',
        status: 'skipped',
        skip_reason: 'quiet_hours',
        scheduled_for: '2026-11-20T12:00:00.000Z',
        updated_at: '2026-11-20T12:00:00.000Z',
        created_at: '2026-11-20T12:00:00.000Z',
      },
      {
        id: '4',
        status: 'pending',
        scheduled_for: '2026-12-12T08:00:00.000Z',
        created_at: '2026-12-11T12:00:00.000Z',
        appointment_start_at_schedule: '2026-12-12T14:00:00.000Z',
        customer_name: 'Alex Pending',
      },
    ], now);

    expect(stats.last7Days.sent).toBe(1);
    expect(stats.last7Days.skipped).toBe(1);
    expect(stats.last7Days.skipReasons).toEqual([{ reason: 'Opted out', count: 1 }]);
    expect(stats.last30Days.skipped).toBe(2);
    expect(stats.last30Days.skipReasons.map((entry) => entry.reason)).toEqual(['Opted out', 'Quiet hours']);
    expect(stats.upcoming).toEqual([
      {
        id: '4',
        customerName: 'Alex Pending',
        scheduledFor: '2026-12-12T08:00:00.000Z',
        appointmentStart: '2026-12-12T14:00:00.000Z',
      },
    ]);
  });

  test('dashboard summary requires a signed-in user', async ({ request }) => {
    const res = await request.get('/api/sms-reminders/dashboard');
    expect(res.status()).toBe(401);
  });

  test('signed-in salon sees texts left, reminder totals and upcoming sends', async ({ request }) => {
    const res = await request.get('/api/sms-reminders/dashboard', {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.visible).toBe(true);
    expect(body.remindersEnabled).toBe(true);
    expect(body.timing).toBe('morning_of');
    expect(body.timingLabel).toContain('Morning of');
    expect(body.texts.remaining).toBe(0);
    expect(body.texts.allocated).toBe(120);
    expect(body.texts.textsRunOut).toBe(true);
    expect(body.last7Days).toMatchObject({ sent: 1, skipped: 1, failed: 1 });
    expect(body.last7Days.skipReasons).toEqual([{ reason: 'Opted out', count: 1 }]);
    expect(body.last30Days).toMatchObject({ sent: 1, skipped: 3, failed: 1 });
    const reasons = body.last30Days.skipReasons.map((entry: { reason: string }) => entry.reason);
    expect(reasons).toEqual(expect.arrayContaining(['Opted out', 'Quiet hours', 'Out of texts']));
    expect(body.upcoming.map((item: { customerName: string }) => item.customerName)).toEqual([
      'Alex Pending',
      'Later Pending',
    ]);
    expect(JSON.stringify(body)).not.toContain('Other Salon Customer');
    expect(JSON.stringify(body)).not.toContain(MOBILE);
  });

  test('a salon without a StyleFlo mobile number does not see the card data', async ({ request }) => {
    const res = await request.get('/api/sms-reminders/dashboard', {
      headers: { Authorization: `Bearer ${otherOwner.token}` },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ visible: false });
  });

  test('dashboard card links to reminder settings and the in-app text pack', async ({ page }) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(ownerEmail);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });

    const card = page.getByTestId('sms-reminders-dashboard-card');
    await expect(card).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('sms-reminders-status')).toContainText('Reminders are on');
    await expect(page.getByTestId('sms-reminders-timing')).toContainText('Morning of');
    await expect(page.getByTestId('sms-reminders-texts-left')).toContainText('0 texts left this period');
    await expect(page.getByTestId('sms-reminders-texts-left')).toContainText('Allowance and packs: 120 texts');
    await expect(card.getByTestId('sms-reminders-paused')).toContainText('Texts have run out. Reminders are paused.');
    await expect(page.getByTestId('sms-reminders-7d-sent')).toHaveText('1');
    await expect(page.getByTestId('sms-reminders-7d-skipped')).toHaveText('1');
    await expect(page.getByTestId('sms-reminders-7d-failed')).toHaveText('1');
    await expect(page.getByTestId('sms-reminders-7d-reasons')).toContainText('Opted out');
    await expect(page.getByTestId('sms-reminders-30d-skipped')).toHaveText('3');
    await expect(page.getByTestId('sms-reminders-30d-reasons')).toContainText('Quiet hours');
    await expect(page.getByTestId('sms-reminders-30d-reasons')).toContainText('Out of texts');
    await expect(page.getByTestId('sms-reminders-upcoming')).toContainText('Alex Pending');
    await expect(page.getByTestId('sms-reminders-upcoming')).not.toContainText('Other Salon Customer');

    await card.getByTestId('sms-reminders-buy-pack').click();
    const packModal = page.getByTestId('addon-upsell-modal');
    await expect(packModal).toBeVisible();
    await expect(packModal).toHaveAttribute('data-category', 'sms_pack');
    await expect(page).toHaveURL(/\/dashboard/);
    await packModal.getByRole('button', { name: 'Close' }).click();

    await card.getByTestId('sms-reminders-open-settings').click();
    await expect(page.getByTestId('telephony-mobile-tab')).toBeVisible();
    await expect(page.getByTestId('sms-reminder-settings-card')).toBeVisible();
    await expect(page).toHaveURL(/tab=telephony/);
    await expect(page).toHaveURL(/channel=mobile/);
    await expect(page.locator('a[target="_blank"]')).toHaveCount(0);
  });
});
