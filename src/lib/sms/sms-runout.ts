import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import { BATCH2_SMS_ALLOWANCE_RUNOUT } from '@/lib/email/system/templates/batch-2';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';
import {
  checkSmsAllowance,
  loadTenantSmsAllowance,
  type SmsAllowanceCheckResult,
} from '@/lib/sms/sms-allowance';
import { usageAlertLevel, type UsageAlertLevel } from '@/lib/usage-alerts';

type LedgerClient = { from: (table: string) => any };

/**
 * Calendar month in Europe/London. The run-out email is sent once per this period.
 */
export function londonBillingMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value || '0000';
  const month = parts.find((part) => part.type === 'month')?.value || '00';
  return `${year}-${month}`;
}

export function smsRunoutIdempotencyKey(tenantId: string, now = new Date()): string {
  return `sms:allowance-runout:${tenantId}:${londonBillingMonth(now)}`;
}

export function smsCapacityAlert(input: { allocated: number; consumed: number }): {
  percentUsed: number;
  alertLevel: UsageAlertLevel;
} | null {
  const allocated = Number(input.allocated || 0);
  const consumed = Number(input.consumed || 0);
  if (allocated <= 0) return null;
  const percentUsed = Math.round((consumed / allocated) * 100);
  const alertLevel = usageAlertLevel(percentUsed);
  if (alertLevel === 'none') return null;
  return { percentUsed, alertLevel };
}

export function smsRemindersPaused(input: { allocated: number; remaining: number }): boolean {
  return Number(input.allocated || 0) > 0 && Number(input.remaining || 0) <= 0;
}

export type SmsRunoutNoticeResult =
  | { ok: true; sent: true; duplicate: boolean; logId: string }
  | { ok: true; sent: false; reason: 'texts_remaining' | 'no_allowance' | 'allowance_unreadable' }
  | { ok: false; sent: false; reason: string };

/**
 * Email the account owner once per London calendar month when texts are used up.
 * A second call in the same month is a duplicate and does not send again.
 */
export async function notifySmsTextsRunOut(
  tenantId: string,
  supabase?: LedgerClient,
  now = new Date(),
): Promise<SmsRunoutNoticeResult> {
  const snapshot = await loadTenantSmsAllowance(tenantId, supabase as any);
  if (!snapshot.ok) {
    return { ok: true, sent: false, reason: 'allowance_unreadable' };
  }
  if (snapshot.balance.allocated <= 0) {
    return { ok: true, sent: false, reason: 'no_allowance' };
  }
  if (snapshot.balance.remaining > 0) {
    return { ok: true, sent: false, reason: 'texts_remaining' };
  }

  const account = await loadAccountEmailContext(tenantId);
  if (!account.ok) {
    return { ok: false, sent: false, reason: account.message };
  }

  const result = await sendSystemEmail({
    templateKey: BATCH2_SMS_ALLOWANCE_RUNOUT,
    tenantId,
    to: account.account.email,
    idempotencyKey: smsRunoutIdempotencyKey(tenantId, now),
    data: {
      businessName: account.account.businessName,
      billingUrl: account.account.billingUrl,
    },
  });
  if (!result.ok) {
    return { ok: false, sent: false, reason: result.message };
  }
  return { ok: true, sent: true, duplicate: result.duplicate, logId: result.logId };
}

export async function observeSmsBalanceAfterUse(
  tenantId: string,
  supabase?: LedgerClient,
): Promise<void> {
  if (supabase) {
    try {
      const { runSmsAutoTopupIfNeeded } = await import('./sms-auto-topup');
      const topup = await runSmsAutoTopupIfNeeded(tenantId, supabase as any);
      if (topup.bought) return;
    } catch (error: unknown) {
      console.error('[sms] auto top-up failed', error);
    }
  }
  await notifySmsTextsRunOut(tenantId, supabase);
}

export type SmsReminderDecision = SmsAllowanceCheckResult & {
  skipReason?: 'no texts left';
};

/**
 * Pre-send decision for a booking reminder. At zero texts the reminder is skipped
 * and the owner is emailed once for the period. After a pack grant, the next call sends.
 */
export async function evaluateSmsReminderAllowance(
  tenantId: string,
  segments: number,
  supabase?: LedgerClient,
): Promise<SmsReminderDecision> {
  let check = await checkSmsAllowance(tenantId, segments, supabase as any);
  if (supabase && check.balance) {
    try {
      const { runSmsAutoTopupIfNeeded } = await import('./sms-auto-topup');
      const topup = await runSmsAutoTopupIfNeeded(tenantId, supabase as any);
      if (topup.reason !== 'off' && topup.reason !== 'above_threshold' && topup.reason !== 'unreadable') {
        check = await checkSmsAllowance(tenantId, segments, supabase as any);
      }
    } catch (error: unknown) {
      console.error('[sms] auto top-up failed', error);
    }
  }
  if (check.balance && smsRemindersPaused(check.balance)) {
    await notifySmsTextsRunOut(tenantId, supabase);
    return { ...check, allowed: false, skipReason: 'no texts left' };
  }
  return check;
}
