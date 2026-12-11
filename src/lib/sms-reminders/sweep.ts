import { createAdminClient } from '@/utils/supabase-admin';
import { checkSmsAllowance } from '@/lib/sms/sms-allowance';
import { isSmsOptedOut as defaultIsSmsOptedOut } from '@/lib/sms/sms-opt-out';
import { sendDirectTwilioSms } from '@/lib/twilio-sms';
import { smsRemindersEnabled } from '@/lib/sms-reminders/kill-switch';
import { buildReminderMessage, reminderOmitsServiceDetails, reminderSenderNumber } from '@/lib/sms-reminders/message';
import { isInSmsQuietHours } from '@/lib/sms-reminders/quiet-hours';
import { computeReminderScheduledSendTime } from '@/lib/sms-reminders/schedule-send-time';
import type { SmsReminderTiming } from '@/lib/sms-reminders/types';
import { normaliseUkMobile } from '@/lib/sms-reminders/uk-mobile';

const HORIZON_MS = 8 * 24 * 60 * 60 * 1000;
const STALE_CLAIM_MS = 15 * 60 * 1000;
const UPCOMING_LIMIT = 300;
const PENDING_LIMIT = 100;

export type ReminderSendInput = {
  from: string;
  to: string;
  body: string;
  tenantId: string;
  statusCallback?: string;
};

export type ReminderSendResult = {
  success: boolean;
  messageSid?: string;
  segments?: number;
  error?: string;
  allowanceBlocked?: boolean;
};

export type ReminderSweepDeps = {
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  admin?: { from: (table: string) => any };
  onlyTenantId?: string;
  isSmsOptedOut?: (tenantId: string, phoneE164: string) => Promise<boolean>;
  checkAllowance?: (
    tenantId: string,
    segments: number,
  ) => Promise<{ allowed: boolean; gateReason?: string; reason?: string }>;
  sendSms?: (input: ReminderSendInput) => Promise<ReminderSendResult>;
};

export type ReminderSweepSummary = {
  enabled: boolean;
  created: number;
  sent: number;
  skipped: number;
  failed: number;
  reasons: Record<string, number>;
};

type TenantReminderRow = {
  id: string;
  sms_reminders_enabled: boolean | null;
  sms_reminder_timing: string | null;
  twilio_mobile_number: string | null;
  company_name: string | null;
  rwg_business_name: string | null;
  business_category_name: string | null;
  business_category_id: string | null;
  trading_address_phone: string | null;
  rwg_phone: string | null;
};

type AppointmentRow = {
  id: string;
  tenant_id: string;
  start_time: string;
  status: string | null;
  is_blockout: boolean | null;
  customer_phone: string | null;
  created_at: string | null;
  services?: { name?: string | null } | { name?: string | null }[] | null;
  tenants?: TenantReminderRow | TenantReminderRow[] | null;
};

function emptySummary(enabled: boolean): ReminderSweepSummary {
  return { enabled, created: 0, sent: 0, skipped: 0, failed: 0, reasons: {} };
}

function note(summary: ReminderSweepSummary, reason: string) {
  summary.reasons[reason] = (summary.reasons[reason] || 0) + 1;
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function serviceName(appointment: AppointmentRow): string {
  const service = one(appointment.services);
  return (service?.name || '').trim();
}

function sameInstant(left: string | Date, right: string | Date): boolean {
  const a = new Date(left).getTime();
  const b = new Date(right).getTime();
  return Number.isFinite(a) && a === b;
}

function timingOf(value: string | null | undefined): SmsReminderTiming {
  return value === 'morning_of' ? 'morning_of' : '24h';
}

export function reminderStatusCallbackUrl(env: NodeJS.ProcessEnv): string | undefined {
  const base = (env.APP_URL || env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/$/, '');
  if (!base.startsWith('https://')) return undefined;
  return `${base}/api/webhooks/twilio/status`;
}

function businessLabel(tenant: TenantReminderRow): string {
  return (tenant.rwg_business_name || tenant.company_name || '').trim();
}

function businessPhone(tenant: TenantReminderRow): string {
  return (tenant.trading_address_phone || tenant.rwg_phone || '').trim();
}

/**
 * Creates missing reminder rows for upcoming bookings and sends those that are due.
 * Rows are claimed with a conditional update so two sweeps cannot send the same one.
 */
export async function runSmsReminderSweep(deps: ReminderSweepDeps = {}): Promise<ReminderSweepSummary> {
  const env = deps.env ?? process.env;
  if (!smsRemindersEnabled(env)) {
    return emptySummary(false);
  }

  const now = (deps.now ?? (() => new Date()))();
  const admin = deps.admin ?? createAdminClient();
  const summary = emptySummary(true);
  const optedOut = deps.isSmsOptedOut ?? defaultIsSmsOptedOut;
  const checkAllowance =
    deps.checkAllowance ??
    ((tenantId: string, segments: number) => checkSmsAllowance(tenantId, segments, admin));
  const sendSms =
    deps.sendSms ??
    (async (input: ReminderSendInput) => {
      const sent = await sendDirectTwilioSms(
        {
          from: input.from,
          to: input.to,
          body: input.body,
          statusCallback: input.statusCallback,
        },
        {
          tenantId: input.tenantId,
          description: 'Appointment reminder SMS',
          enforceAllowance: true,
        },
      );
      return {
        success: sent.success,
        messageSid: sent.messageSid,
        segments: sent.segments,
        error: sent.error,
        allowanceBlocked: sent.allowanceBlocked,
      };
    });

  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS).toISOString();
  let reclaim = admin
    .from('appointment_reminders')
    .update({ status: 'pending', updated_at: now.toISOString() })
    .eq('status', 'claimed')
    .lt('updated_at', staleBefore);
  if (deps.onlyTenantId) reclaim = reclaim.eq('tenant_id', deps.onlyTenantId);
  await reclaim;

  await createMissingReminders(admin, now, deps.onlyTenantId, summary);
  await sendDueReminders(admin, now, env, deps.onlyTenantId, summary, {
    optedOut,
    checkAllowance,
    sendSms,
  });
  return summary;
}

async function insertReminder(
  admin: { from: (table: string) => any },
  row: Record<string, unknown>,
): Promise<boolean> {
  const { data, error } = await admin.from('appointment_reminders').insert(row).select('id');
  if (error) {
    if (error.code === '23505') return false;
    console.error('[SMS reminders] Could not insert reminder row', error.code || 'unknown');
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

async function createMissingReminders(
  admin: { from: (table: string) => any },
  now: Date,
  onlyTenantId: string | undefined,
  summary: ReminderSweepSummary,
) {
  let tenantQuery = admin
    .from('tenants')
    .select(
      'id, sms_reminders_enabled, sms_reminder_timing, twilio_mobile_number, company_name, rwg_business_name, business_category_name, business_category_id, trading_address_phone, rwg_phone',
    )
    .eq('sms_reminders_enabled', true);
  if (onlyTenantId) tenantQuery = tenantQuery.eq('id', onlyTenantId);
  const { data: tenants, error: tenantError } = await tenantQuery;
  if (tenantError) {
    console.error('[SMS reminders] Could not load tenants', tenantError.code || 'unknown');
    return;
  }
  const enabled = (tenants || []) as TenantReminderRow[];
  if (enabled.length === 0) return;

  const horizon = new Date(now.getTime() + HORIZON_MS).toISOString();
  const { data: appointments, error } = await admin
    .from('appointments')
    .select('id, tenant_id, start_time, status, is_blockout, customer_phone, created_at, services(name)')
    .in(
      'tenant_id',
      enabled.map((tenant) => tenant.id),
    )
    .eq('status', 'booked')
    .eq('is_blockout', false)
    .gt('start_time', now.toISOString())
    .lt('start_time', horizon)
    .limit(UPCOMING_LIMIT);
  if (error) {
    console.error('[SMS reminders] Could not load appointments', error.code || 'unknown');
    return;
  }

  const byId = new Map(enabled.map((tenant) => [tenant.id, tenant]));
  for (const appointment of (appointments || []) as AppointmentRow[]) {
    const tenant = byId.get(appointment.tenant_id);
    if (!tenant) continue;
    const schedule = computeReminderScheduledSendTime({
      appointmentStart: new Date(appointment.start_time),
      timing: timingOf(tenant.sms_reminder_timing),
      referenceNow: appointment.created_at ? new Date(appointment.created_at) : now,
    });
    const inserted = await insertReminder(admin, {
      tenant_id: appointment.tenant_id,
      appointment_id: appointment.id,
      appointment_start_at_schedule: appointment.start_time,
      scheduled_for: schedule.ok ? schedule.scheduledFor.toISOString() : now.toISOString(),
      status: schedule.ok ? 'pending' : 'skipped',
      skip_reason: schedule.ok
        ? null
        : schedule.skipReason === 'send_window_passed'
          ? 'booked_inside_window'
          : schedule.skipReason,
    });
    if (inserted) summary.created += 1;
  }
}

async function markSkipped(
  admin: { from: (table: string) => any },
  id: string,
  reason: string,
  summary: ReminderSweepSummary,
) {
  const { data, error } = await admin
    .from('appointment_reminders')
    .update({
      status: 'skipped',
      skip_reason: reason,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .in('status', ['pending', 'claimed'])
    .select('id');
  if (error) {
    console.error('[SMS reminders] Could not mark skipped', error.code || 'unknown');
    return;
  }
  if (Array.isArray(data) && data.length > 0) {
    summary.skipped += 1;
    note(summary, reason);
  }
}

async function sendDueReminders(
  admin: { from: (table: string) => any },
  now: Date,
  env: NodeJS.ProcessEnv,
  onlyTenantId: string | undefined,
  summary: ReminderSweepSummary,
  ports: {
    optedOut: (tenantId: string, phoneE164: string) => Promise<boolean>;
    checkAllowance: (
      tenantId: string,
      segments: number,
    ) => Promise<{ allowed: boolean; gateReason?: string; reason?: string }>;
    sendSms: (input: ReminderSendInput) => Promise<ReminderSendResult>;
  },
) {
  let pendingQuery = admin
    .from('appointment_reminders')
    .select('id, tenant_id, appointment_id, appointment_start_at_schedule, scheduled_for, status')
    .eq('status', 'pending')
    .order('scheduled_for', { ascending: true })
    .limit(PENDING_LIMIT);
  if (onlyTenantId) pendingQuery = pendingQuery.eq('tenant_id', onlyTenantId);
  const { data: pending, error } = await pendingQuery;
  if (error) {
    console.error('[SMS reminders] Could not load pending reminders', error.code || 'unknown');
    return;
  }

  const callbackUrl = reminderStatusCallbackUrl(env);
  for (const row of pending || []) {
    try {
      await processPendingReminder(admin, row, now, callbackUrl, summary, ports);
    } catch (err) {
      summary.failed += 1;
      console.error('[SMS reminders] Reminder row failed', {
        id: row.id,
        message: err instanceof Error ? err.message : 'error',
      });
    }
  }
}

async function processPendingReminder(
  admin: { from: (table: string) => any },
  row: {
    id: string;
    tenant_id: string;
    appointment_id: string;
    appointment_start_at_schedule: string;
    scheduled_for: string;
  },
  now: Date,
  callbackUrl: string | undefined,
  summary: ReminderSweepSummary,
  ports: {
    optedOut: (tenantId: string, phoneE164: string) => Promise<boolean>;
    checkAllowance: (
      tenantId: string,
      segments: number,
    ) => Promise<{ allowed: boolean; gateReason?: string; reason?: string }>;
    sendSms: (input: ReminderSendInput) => Promise<ReminderSendResult>;
  },
) {
  const { data: appointment, error } = await admin
    .from('appointments')
    .select(
      'id, tenant_id, start_time, status, is_blockout, customer_phone, created_at, services(name), tenants(sms_reminders_enabled, sms_reminder_timing, twilio_mobile_number, company_name, rwg_business_name, business_category_name, business_category_id, trading_address_phone, rwg_phone)',
    )
    .eq('id', row.appointment_id)
    .maybeSingle();
  if (error) throw new Error(error.message || 'appointment read failed');

  const appt = appointment as AppointmentRow | null;
  const due = new Date(row.scheduled_for).getTime() <= now.getTime();

  if (!appt || appt.is_blockout) {
    if (due || appt?.is_blockout) await markSkipped(admin, row.id, appt?.is_blockout ? 'blockout' : 'cancelled', summary);
    return;
  }
  if (appt.status !== 'booked') {
    await markSkipped(admin, row.id, 'cancelled', summary);
    return;
  }
  if (!sameInstant(appt.start_time, row.appointment_start_at_schedule)) {
    await markSkipped(admin, row.id, 'moved', summary);
    return;
  }
  if (!due) return;
  if (new Date(appt.start_time).getTime() <= now.getTime()) {
    await markSkipped(admin, row.id, 'appointment_started', summary);
    return;
  }

  const tenant = one(appt.tenants);
  if (!tenant?.sms_reminders_enabled) {
    await markSkipped(admin, row.id, 'reminders_disabled', summary);
    return;
  }
  const from = reminderSenderNumber(tenant.twilio_mobile_number);
  if (!from) {
    await markSkipped(admin, row.id, 'no_styleflo_number', summary);
    return;
  }
  const to = normaliseUkMobile(appt.customer_phone);
  if (!to) {
    await markSkipped(admin, row.id, 'no_mobile', summary);
    return;
  }
  if (await ports.optedOut(row.tenant_id, to)) {
    await markSkipped(admin, row.id, 'opted_out', summary);
    return;
  }
  if (isInSmsQuietHours(now)) {
    await markSkipped(admin, row.id, 'quiet_hours', summary);
    return;
  }

  const message = buildReminderMessage({
    businessName: businessLabel(tenant),
    serviceName: serviceName(appt),
    appointmentStart: new Date(appt.start_time),
    businessPhone: businessPhone(tenant),
    clinic: reminderOmitsServiceDetails(tenant.business_category_name, tenant.business_category_id),
  });
  const allowance = await ports.checkAllowance(row.tenant_id, message.segments);
  if (!allowance.allowed) {
    await markSkipped(admin, row.id, 'no_texts_left', summary);
    return;
  }

  const { data: claimed, error: claimError } = await admin
    .from('appointment_reminders')
    .update({ status: 'claimed', updated_at: now.toISOString() })
    .eq('id', row.id)
    .eq('status', 'pending')
    .select('id');
  if (claimError) throw new Error(claimError.message || 'claim failed');
  if (!Array.isArray(claimed) || claimed.length !== 1) return;

  let sent: ReminderSendResult;
  try {
    sent = await ports.sendSms({
      from,
      to,
      body: message.body,
      tenantId: row.tenant_id,
      statusCallback: callbackUrl,
    });
  } catch (err) {
    await admin
      .from('appointment_reminders')
      .update({
        status: 'failed',
        error_code: 'send_failed',
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'claimed');
    summary.failed += 1;
    note(summary, 'send_failed');
    console.error('[SMS reminders] Send threw', err instanceof Error ? err.message : 'error');
    return;
  }

  if (!sent.success || !sent.messageSid) {
    if (sent.allowanceBlocked) {
      await markSkipped(admin, row.id, 'no_texts_left', summary);
      return;
    }
    await admin
      .from('appointment_reminders')
      .update({
        status: 'failed',
        error_code: 'send_failed',
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'claimed');
    summary.failed += 1;
    note(summary, 'send_failed');
    return;
  }

  const segments = sent.segments && sent.segments > 0 ? sent.segments : message.segments;
  const { error: sentError } = await admin
    .from('appointment_reminders')
    .update({
      status: 'sent',
      sent_at: new Date().toISOString(),
      twilio_message_sid: sent.messageSid,
      segments,
      twilio_delivery_status: 'queued',
      skip_reason: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
    .eq('status', 'claimed');
  if (sentError) {
    summary.failed += 1;
    console.error('[SMS reminders] Sent but could not store the SID', sentError.code || 'unknown');
    return;
  }
  summary.sent += 1;
}
