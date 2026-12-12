import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import {
  BATCH2_SMS_ALLOWANCE_RUNOUT,
  BATCH2_SMS_ALLOWANCE_WARNING,
  BATCH2_SMS_NO_ALLOWANCE,
  BATCH2_VOICE_MINUTES_RUNOUT,
  BATCH2_VOICE_MINUTES_WARNING,
} from '@/lib/email/system/templates/batch-2';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';
import {
  loadTenantVoiceGateAllowance,
  SMS_USAGE_FEATURE_ID,
  VOICE_USAGE_FEATURE_ID,
} from '@/lib/entitlements';
import { loadTenantSmsAllowance } from '@/lib/sms/sms-allowance';
import { londonBillingMonth, smsRunoutPeriodKey } from '@/lib/sms/sms-runout';
import { shouldOfferVoiceAutoTopupInEmail } from '@/lib/voice/voice-auto-topup-offer';
import { USAGE_ALERT_WARNING_PERCENT } from '@/lib/usage-alerts';

type LedgerClient = { from: (table: string) => any };

export type UsageThresholdFeatureId = typeof SMS_USAGE_FEATURE_ID | typeof VOICE_USAGE_FEATURE_ID;

export function usageThresholdIdempotencyKey(input: {
  featureId: UsageThresholdFeatureId;
  level: 'warning' | 'limit' | 'no_allowance';
  tenantId: string;
  periodKey: string;
}): string {
  return `usage:${input.featureId}:${input.level}:${input.tenantId}:${input.periodKey}`;
}

function crossedWarning(consumed: number, allocated: number): boolean {
  if (allocated <= 0) return false;
  const percentUsed = (consumed / allocated) * 100;
  return percentUsed >= USAGE_ALERT_WARNING_PERCENT && consumed < allocated;
}

function atLimit(consumed: number, allocated: number): boolean {
  return allocated > 0 && consumed >= allocated;
}

/**
 * After metering, email the account owner once per threshold period (London month plus allocated total).
 */
export async function notifyUsageThreshold(
  tenantId: string,
  featureId: UsageThresholdFeatureId,
  supabase?: LedgerClient,
  now = new Date(),
): Promise<void> {
  const account = await loadAccountEmailContext(tenantId);
  if (!account.ok) return;

  if (featureId === SMS_USAGE_FEATURE_ID) {
    const snapshot = await loadTenantSmsAllowance(tenantId, supabase as any);
    if (!snapshot.ok) return;

    const { allocated, consumed, remaining } = snapshot.balance;
    if (allocated <= 0) return;

    const periodKey = smsRunoutPeriodKey(allocated, now);

    if (remaining <= 0 || atLimit(consumed, allocated)) {
      await sendSystemEmail({
        templateKey: BATCH2_SMS_ALLOWANCE_RUNOUT,
        tenantId,
        to: account.account.email,
        idempotencyKey: usageThresholdIdempotencyKey({
          featureId,
          level: 'limit',
          tenantId,
          periodKey,
        }),
        data: {
          businessName: account.account.businessName,
          billingUrl: account.account.billingUrl,
        },
      });
      return;
    }

    if (crossedWarning(consumed, allocated)) {
      await sendSystemEmail({
        templateKey: BATCH2_SMS_ALLOWANCE_WARNING,
        tenantId,
        to: account.account.email,
        idempotencyKey: usageThresholdIdempotencyKey({
          featureId,
          level: 'warning',
          tenantId,
          periodKey,
        }),
        data: {
          businessName: account.account.businessName,
          billingUrl: account.account.billingUrl,
          used: String(consumed),
          total: String(allocated),
        },
      });
    }
    return;
  }

  if (featureId === VOICE_USAGE_FEATURE_ID) {
    const gate = await loadTenantVoiceGateAllowance(tenantId, supabase as any);
    if (!gate.ok || gate.snapshot.allowanceMinutes === null) return;

    const allocated = gate.snapshot.allowanceMinutes;
    if (allocated <= 0) return;

    const consumed = gate.snapshot.consumed;
    const periodKey = smsRunoutPeriodKey(allocated, now);

    if (atLimit(consumed, allocated)) {
      await sendSystemEmail({
        templateKey: BATCH2_VOICE_MINUTES_RUNOUT,
        tenantId,
        to: account.account.email,
        idempotencyKey: usageThresholdIdempotencyKey({
          featureId,
          level: 'limit',
          tenantId,
          periodKey,
        }),
        data: {
          businessName: account.account.businessName,
          billingUrl: account.account.billingUrl,
        },
      });
      return;
    }

    if (crossedWarning(consumed, allocated)) {
      const showVoiceAutoTopupOffer = (await shouldOfferVoiceAutoTopupInEmail(tenantId, supabase as any))
        ? 'true'
        : 'false';
      await sendSystemEmail({
        templateKey: BATCH2_VOICE_MINUTES_WARNING,
        tenantId,
        to: account.account.email,
        idempotencyKey: usageThresholdIdempotencyKey({
          featureId,
          level: 'warning',
          tenantId,
          periodKey,
        }),
        data: {
          businessName: account.account.businessName,
          billingUrl: account.account.billingUrl,
          used: String(consumed),
          total: String(allocated),
          showVoiceAutoTopupOffer,
        },
      });
    }
  }
}

/**
 * When inbound replies are blocked and the account has no texts at all.
 */
export async function notifySmsAccountHasNoTexts(tenantId: string, now = new Date()): Promise<void> {
  const account = await loadAccountEmailContext(tenantId);
  if (!account.ok) return;

  const periodKey = `${londonBillingMonth(now)}:0`;
  await sendSystemEmail({
    templateKey: BATCH2_SMS_NO_ALLOWANCE,
    tenantId,
    to: account.account.email,
    idempotencyKey: usageThresholdIdempotencyKey({
      featureId: SMS_USAGE_FEATURE_ID,
      level: 'no_allowance',
      tenantId,
      periodKey,
    }),
    data: {
      businessName: account.account.businessName,
      billingUrl: account.account.billingUrl,
    },
  });
}