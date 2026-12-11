import type { SupabaseClient } from '@supabase/supabase-js';
import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import { BATCH2_SMS_ALLOWANCE_RUNOUT } from '@/lib/email/system/templates/batch-2';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';
import { SMS_USAGE_FEATURE_ID } from '@/lib/entitlements';
import {
  checkSmsAllowance,
  loadTenantSmsAllowance,
  type SmsAllowanceCheckResult,
} from '@/lib/sms/sms-allowance';
import { notifyUsageThreshold, usageThresholdIdempotencyKey } from '@/lib/usage-threshold-notify';
import { usageAlertLevel, type UsageAlertLevel } from '@/lib/usage-alerts';
import { isSmsOptedOut, normaliseSmsPhone } from '@/lib/twilio-sms/opt-out';

type LedgerClient = { from: (table: string) => any };

export const SMS_RUNOUT_FINAL_REPLY_METER_LABEL = 'Run-out final reply';

export const SMS_REPLY_BLOCKED_FLAG = 'sms_reply_blocked_runout';

/**
 * Calendar month in Europe/London. Used in usage-alert period keys.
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

/** Changes when the month turns or the allocated total changes (pack, auto top-up, renewal). */
export function smsRunoutPeriodKey(allocated: number, now = new Date()): string {
  return `${londonBillingMonth(now)}:${Math.max(0, Math.floor(Number(allocated) || 0))}`;
}

export function smsRunoutIdempotencyKey(tenantId: string, allocated: number, now = new Date()): string {
  return usageThresholdIdempotencyKey({
    featureId: SMS_USAGE_FEATURE_ID,
    level: 'limit',
    tenantId,
    periodKey: smsRunoutPeriodKey(allocated, now),
  });
}

export function isSmsReplyBlockEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.SMS_REPLY_BLOCK_ENABLED ?? '').trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  const appEnv = (env.APP_ENV || env.NODE_ENV || '').toLowerCase();
  return appEnv === 'staging' || appEnv === 'test';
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

export function resolveSmsBusinessPhone(tenant: {
  trading_address_phone?: string | null;
  rwg_phone?: string | null;
}): string | null {
  const phone = (tenant.trading_address_phone || tenant.rwg_phone || '').trim();
  if (phone.replace(/\D/g, '').length < 6) return null;
  return phone;
}

export function buildSmsRunoutFinalCustomerText(businessName: string, businessPhone: string): string {
  const name = businessName.trim() || 'This business';
  return `Sorry, ${name} can't reply by text right now. Please call us on ${businessPhone}.`;
}

export type SmsRunoutNoticeResult =
  | { ok: true; sent: true; duplicate: boolean; logId: string }
  | { ok: true; sent: false; reason: 'texts_remaining' | 'no_allowance' | 'allowance_unreadable' }
  | { ok: false; sent: false; reason: string };

/**
 * Email the account owner once per run-out period when texts are used up.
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
    idempotencyKey: smsRunoutIdempotencyKey(tenantId, snapshot.balance.allocated, now),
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
  try {
    await notifyUsageThreshold(tenantId, SMS_USAGE_FEATURE_ID, supabase);
  } catch (error: unknown) {
    console.error('[sms] usage threshold email failed', error);
  }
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

export type InboundReplyAllowanceDecision = SmsAllowanceCheckResult & {
  blockReply?: boolean;
  runoutPeriodKey?: string;
};

/**
 * Whether an inbound customer text may receive an AI reply. Mirrors reminder allowance,
 * but blocks when there is no SMS allowance at all or no texts remain.
 */
export async function evaluateInboundReplyAllowance(
  tenantId: string,
  supabase?: LedgerClient,
): Promise<InboundReplyAllowanceDecision> {
  let check = await checkSmsAllowance(tenantId, 1, supabase as any);

  if (check.gateReason === 'fail_open') {
    return check;
  }

  let afterTopup = check;
  if (supabase && check.balance && check.gateReason !== 'no_mobile_bolt_on') {
    try {
      const { runSmsAutoTopupIfNeeded } = await import('./sms-auto-topup');
      const topup = await runSmsAutoTopupIfNeeded(tenantId, supabase as any);
      if (topup.reason !== 'off' && topup.reason !== 'above_threshold' && topup.reason !== 'unreadable') {
        afterTopup = await checkSmsAllowance(tenantId, 1, supabase as any);
      }
    } catch (error: unknown) {
      console.error('[sms] auto top-up failed', error);
    }
  }
  check = afterTopup;

  if (check.allowed) {
    return check;
  }

  if (check.gateReason === 'no_mobile_bolt_on' || check.gateReason === 'no_texts_left') {
    const allocated = check.balance?.allocated ?? 0;
    return {
      ...check,
      blockReply: true,
      runoutPeriodKey: smsRunoutPeriodKey(allocated),
    };
  }

  return check;
}

export type TrySendRunoutFinalReplyResult =
  | { sent: false; reason: 'opted_out' | 'no_business_phone' | 'duplicate' | 'opt_out_unreadable' }
  | { sent: true; body: string };

/**
 * One final customer SMS per run-out period. Caller must meter the outbound body when sent is true.
 */
export async function trySendRunoutFinalReply(
  supabase: SupabaseClient,
  input: {
    tenantId: string;
    customerPhoneE164: string;
    businessName: string;
    businessPhone: string | null;
    runoutPeriodKey: string;
  },
): Promise<TrySendRunoutFinalReplyResult> {
  const customer = normaliseSmsPhone(input.customerPhoneE164);
  if (!customer) {
    return { sent: false, reason: 'no_business_phone' };
  }

  try {
    const optedOut = await isSmsOptedOut(input.tenantId, customer, supabase);
    if (optedOut) {
      return { sent: false, reason: 'opted_out' };
    }
  } catch {
    return { sent: false, reason: 'opt_out_unreadable' };
  }

  const phone = (input.businessPhone || '').trim();
  if (phone.replace(/\D/g, '').length < 6) {
    return { sent: false, reason: 'no_business_phone' };
  }

  const { data, error } = await supabase
    .from('sms_runout_final_replies')
    .insert({
      tenant_id: input.tenantId,
      customer_phone_e164: customer,
      runout_key: input.runoutPeriodKey,
    })
    .select('id')
    .maybeSingle();

  if (error) {
    if (error.code === '23505') {
      return { sent: false, reason: 'duplicate' };
    }
    throw new Error(`sms_runout_final_replies insert failed: ${error.message}`);
  }
  if (!data?.id) {
    return { sent: false, reason: 'duplicate' };
  }

  const body = buildSmsRunoutFinalCustomerText(input.businessName, phone);
  return { sent: true, body };
}

export async function markConversationSmsReplyBlocked(
  supabase: SupabaseClient,
  conversationId: string,
): Promise<void> {
  const { data, error } = await supabase
    .from('conversations')
    .select('configuration_json')
    .eq('id', conversationId)
    .maybeSingle();
  if (error || !data) return;

  const current = (data.configuration_json || {}) as Record<string, unknown>;
  const { error: updateError } = await supabase
    .from('conversations')
    .update({
      configuration_json: {
        ...current,
        [SMS_REPLY_BLOCKED_FLAG]: true,
      },
    })
    .eq('id', conversationId);

  if (updateError) {
    console.error('[sms] conversation run-out flag failed', updateError.message);
  }
}