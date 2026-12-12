import type { SmsReminderTiming } from '@/lib/sms-reminders/types';

export const REMINDER_WINDOW_MS = {
  sevenDays: 7 * 24 * 60 * 60 * 1000,
  thirtyDays: 30 * 24 * 60 * 60 * 1000,
} as const;

export const UPCOMING_REMINDER_LIMIT = 5;

const KNOWN_SKIP_REASONS: Array<{ match: RegExp; label: string }> = [
  { match: /opt(?:ed)?[\s_-]*out|suppress|21610/i, label: 'Opted out' },
  { match: /no[\s_-]*texts|out of texts|allowance/i, label: 'Out of texts' },
  { match: /quiet/i, label: 'Quiet hours' },
  { match: /no[\s_-]*mobile|landline/i, label: 'No mobile' },
  { match: /cancel/i, label: 'Cancelled' },
  { match: /inside|too soon|lead window/i, label: 'Booked inside the reminder window' },
];

export type ReminderActivityRow = {
  id: string;
  status: string;
  skip_reason?: string | null;
  scheduled_for: string;
  sent_at?: string | null;
  updated_at?: string | null;
  created_at: string;
  appointment_start_at_schedule?: string | null;
  customer_name?: string | null;
};

export type ReminderWindowStats = {
  sent: number;
  skipped: number;
  failed: number;
  skipReasons: Array<{ reason: string; count: number }>;
};

export type UpcomingReminder = {
  id: string;
  customerName: string;
  scheduledFor: string;
  appointmentStart: string;
};

export type SmsReminderDashboardStats = {
  last7Days: ReminderWindowStats;
  last30Days: ReminderWindowStats;
  upcoming: UpcomingReminder[];
};

export function labelSkipReason(reason: string | null | undefined): string {
  const raw = (reason || '').trim();
  if (!raw) return 'No reason recorded';
  const known = KNOWN_SKIP_REASONS.find((entry) => entry.match.test(raw));
  return known ? known.label : raw;
}

export function timingLabel(timing: SmsReminderTiming): string {
  if (timing === 'morning_of') {
    return 'Morning of the appointment (08:00 UK, or 20:00 the evening before if it starts before 09:30)';
  }
  return '24 hours before the appointment';
}

export function reminderActivityAt(row: Pick<ReminderActivityRow, 'status' | 'sent_at' | 'updated_at' | 'created_at'>): number | null {
  const stamp = row.status === 'sent'
    ? row.sent_at || row.updated_at || row.created_at
    : row.updated_at || row.sent_at || row.created_at;
  const ms = Date.parse(stamp || '');
  return Number.isNaN(ms) ? null : ms;
}

function emptyWindow(): ReminderWindowStats {
  return { sent: 0, skipped: 0, failed: 0, skipReasons: [] };
}

function addToWindow(windowStats: ReminderWindowStats, row: ReminderActivityRow) {
  if (row.status === 'sent') {
    windowStats.sent += 1;
    return;
  }
  if (row.status === 'failed') {
    windowStats.failed += 1;
    return;
  }
  if (row.status === 'skipped') {
    windowStats.skipped += 1;
    const reason = labelSkipReason(row.skip_reason);
    const existing = windowStats.skipReasons.find((entry) => entry.reason === reason);
    if (existing) {
      existing.count += 1;
    } else {
      windowStats.skipReasons.push({ reason, count: 1 });
    }
  }
}

function sortReasons(windowStats: ReminderWindowStats) {
  windowStats.skipReasons.sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'en-GB'));
}

export function buildSmsReminderDashboardStats(
  rows: ReminderActivityRow[],
  now: Date = new Date(),
): SmsReminderDashboardStats {
  const nowMs = now.getTime();
  const last7Days = emptyWindow();
  const last30Days = emptyWindow();

  for (const row of rows) {
    if (row.status === 'pending') continue;
    const at = reminderActivityAt(row);
    if (at == null) continue;
    const age = nowMs - at;
    if (age < 0 || age > REMINDER_WINDOW_MS.thirtyDays) continue;
    addToWindow(last30Days, row);
    if (age <= REMINDER_WINDOW_MS.sevenDays) {
      addToWindow(last7Days, row);
    }
  }

  sortReasons(last7Days);
  sortReasons(last30Days);

  const upcoming = rows
    .filter((row) => row.status === 'pending' && Date.parse(row.scheduled_for) >= nowMs)
    .sort((a, b) => Date.parse(a.scheduled_for) - Date.parse(b.scheduled_for))
    .slice(0, UPCOMING_REMINDER_LIMIT)
    .map((row) => ({
      id: row.id,
      customerName: (row.customer_name || '').trim() || 'Customer',
      scheduledFor: row.scheduled_for,
      appointmentStart: row.appointment_start_at_schedule || row.scheduled_for,
    }));

  return { last7Days, last30Days, upcoming };
}
