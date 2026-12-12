import { loadTenantSmsAllowance } from '@/lib/sms/sms-allowance';
import {
  buildSmsReminderDashboardStats,
  timingLabel,
  type ReminderActivityRow,
  type SmsReminderDashboardStats,
} from '@/lib/sms-reminders/dashboard-summary';
import { parseSmsReminderTiming } from '@/lib/sms-reminders/eligibility';
import type { SmsReminderTiming } from '@/lib/sms-reminders/types';

type QueryClient = { from: (table: string) => any };

export type SmsReminderTextsLeft = {
  allocated: number;
  consumed: number;
  remaining: number;
  /** Allowance and packs are both used up, so reminders cannot be sent. */
  textsRunOut: boolean;
};

export type SmsReminderDashboardSummary = {
  visible: true;
  remindersEnabled: boolean;
  timing: SmsReminderTiming;
  timingLabel: string;
  texts: SmsReminderTextsLeft | null;
} & SmsReminderDashboardStats;

export type SmsReminderDashboardResponse =
  | SmsReminderDashboardSummary
  | { visible: false };

const REMINDER_COLUMNS = 'id, status, skip_reason, scheduled_for, sent_at, updated_at, created_at, appointment_start_at_schedule';

function customerNameFromJoin(appointments: unknown): string | null {
  if (!appointments) return null;
  const row = Array.isArray(appointments) ? appointments[0] : appointments;
  if (!row || typeof row !== 'object') return null;
  const name = (row as { customer_name?: unknown }).customer_name;
  return typeof name === 'string' ? name : null;
}

function asActivityRow(row: Record<string, unknown>): ReminderActivityRow {
  return {
    id: String(row.id),
    status: String(row.status || ''),
    skip_reason: typeof row.skip_reason === 'string' ? row.skip_reason : null,
    scheduled_for: String(row.scheduled_for || ''),
    sent_at: typeof row.sent_at === 'string' ? row.sent_at : null,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
    created_at: String(row.created_at || ''),
    appointment_start_at_schedule: typeof row.appointment_start_at_schedule === 'string'
      ? row.appointment_start_at_schedule
      : null,
    customer_name: customerNameFromJoin(row.appointments),
  };
}

export async function loadSmsReminderDashboard(
  tenantId: string,
  supabase: QueryClient,
  now: Date = new Date(),
): Promise<{ ok: true; summary: SmsReminderDashboardResponse } | { ok: false; error: string }> {
  const tenantResult = await supabase
    .from('tenants')
    .select('twilio_mobile_number, sms_reminders_enabled, sms_reminder_timing')
    .eq('id', tenantId)
    .maybeSingle();

  if (tenantResult?.error) {
    return { ok: false, error: tenantResult.error.message || 'Could not read reminder settings.' };
  }

  const tenant = tenantResult?.data as {
    twilio_mobile_number?: string | null;
    sms_reminders_enabled?: boolean | null;
    sms_reminder_timing?: string | null;
  } | null;

  const mobile = (tenant?.twilio_mobile_number || '').trim();
  if (!mobile) {
    return { ok: true, summary: { visible: false } };
  }

  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const [byUpdated, bySent, upcomingResult, allowance] = await Promise.all([
    supabase
      .from('appointment_reminders')
      .select(REMINDER_COLUMNS)
      .eq('tenant_id', tenantId)
      .neq('status', 'pending')
      .gte('updated_at', since),
    supabase
      .from('appointment_reminders')
      .select(REMINDER_COLUMNS)
      .eq('tenant_id', tenantId)
      .neq('status', 'pending')
      .gte('sent_at', since),
    supabase
      .from('appointment_reminders')
      .select(`${REMINDER_COLUMNS}, appointments(customer_name)`)
      .eq('tenant_id', tenantId)
      .eq('status', 'pending')
      .gte('scheduled_for', now.toISOString())
      .order('scheduled_for', { ascending: true })
      .limit(5),
    loadTenantSmsAllowance(tenantId, supabase),
  ]);

  const readError = byUpdated?.error || bySent?.error || upcomingResult?.error;
  if (readError) {
    return { ok: false, error: readError.message || 'Could not read appointment reminders.' };
  }

  const merged = new Map<string, ReminderActivityRow>();
  for (const row of [...(byUpdated?.data ?? []), ...(bySent?.data ?? []), ...(upcomingResult?.data ?? [])]) {
    const activity = asActivityRow(row as Record<string, unknown>);
    const previous = merged.get(activity.id);
    merged.set(activity.id, previous ? { ...previous, ...activity, customer_name: activity.customer_name || previous.customer_name } : activity);
  }

  const stats = buildSmsReminderDashboardStats([...merged.values()], now);
  const timing = parseSmsReminderTiming(tenant?.sms_reminder_timing) || '24h';
  const texts = allowance.ok
    ? {
        allocated: allowance.balance.allocated,
        consumed: allowance.balance.consumed,
        remaining: allowance.balance.remaining,
        textsRunOut: allowance.balance.remaining <= 0,
      }
    : null;

  return {
    ok: true,
    summary: {
      visible: true,
      remindersEnabled: tenant?.sms_reminders_enabled !== false,
      timing,
      timingLabel: timingLabel(timing),
      texts,
      ...stats,
    },
  };
}
