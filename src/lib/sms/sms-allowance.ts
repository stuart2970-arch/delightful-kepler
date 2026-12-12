import {
  createAdminClient,
  getTenantEffectiveLimit,
  loadCurrentPeriodSmsConsumption,
  loadMonthlySmsAllowanceInLedger,
  loadPurchasedPackSmsAllocationInLedger,
  loadRolloverBalance,
  logMeteredUsage,
  resolveSmsAllowance,
  SMS_USAGE_FEATURE_ID,
} from '@/lib/entitlements';
import { countSmsSegments } from '@/lib/sms/sms-segments';

export { countSmsSegments };

import type { SmsMeteringBalance } from '@/lib/entitlements';

export type SmsAllowanceBalance = SmsMeteringBalance;

export type SmsAllowanceCheckResult = {
  allowed: boolean;
  segmentsRequested: number;
  balance: SmsAllowanceBalance | null;
  /** Human-readable reason for reminder sender / logs. */
  reason?: string;
  /** fail_open when ledger reads fail — same posture as inbound voice minutes. */
  gateReason: 'under_allowance' | 'no_texts_left' | 'insufficient_for_request' | 'fail_open' | 'no_mobile_bolt_on';
};

export async function loadTenantSmsAllowance(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
): Promise<{ ok: true; balance: SmsAllowanceBalance } | { ok: false; error: string }> {
  const balanceRead = await loadRolloverBalance(tenantId, supabase);
  if (balanceRead.error) {
    return { ok: false, error: balanceRead.error };
  }

  const [monthly, period, catalogLimit] = await Promise.all([
    loadMonthlySmsAllowanceInLedger(tenantId, supabase),
    loadCurrentPeriodSmsConsumption(tenantId, supabase),
    getTenantEffectiveLimit(tenantId, SMS_USAGE_FEATURE_ID),
  ]);

  if (monthly.error || period.error) {
    return { ok: false, error: monthly.error || period.error || 'usage_ledger read failed' };
  }

  const addonCatalogLimit = catalogLimit == null ? 0 : Number(catalogLimit);

  const balance = resolveSmsAllowance({
    packAllocated: balanceRead.balance.sms_allocated,
    packConsumed: balanceRead.balance.sms_consumed,
    monthlyAllowanceInLedger: monthly.quantity,
    addonCatalogLimit,
    currentPeriodConsumed: period.consumed,
  });

  return { ok: true, balance };
}

/**
 * Pre-send check for proactive outbound SMS (booking reminders). Inbound AI replies do not call this.
 */
export async function checkSmsAllowance(
  tenantId: string,
  segments: number,
  supabase: { from: (table: string) => any } = createAdminClient(),
): Promise<SmsAllowanceCheckResult> {
  const requested = Math.max(0, Math.floor(Number(segments) || 0));
  if (requested <= 0) {
    return {
      allowed: true,
      segmentsRequested: 0,
      balance: { allocated: 0, consumed: 0, remaining: 0 },
      gateReason: 'under_allowance',
    };
  }

  const snapshot = await loadTenantSmsAllowance(tenantId, supabase);
  if (!snapshot.ok) {
    return {
      allowed: true,
      segmentsRequested: requested,
      balance: null,
      reason: snapshot.error,
      gateReason: 'fail_open',
    };
  }

  const { balance } = snapshot;
  if (balance.allocated <= 0) {
    return {
      allowed: false,
      segmentsRequested: requested,
      balance,
      reason: 'No SMS allowance is active for this account. Add the UK mobile bolt-on or buy a text pack.',
      gateReason: 'no_mobile_bolt_on',
    };
  }

  if (balance.remaining <= 0) {
    return {
      allowed: false,
      segmentsRequested: requested,
      balance,
      reason: 'No texts left on your allowance or packs.',
      gateReason: 'no_texts_left',
    };
  }

  if (balance.remaining < requested) {
    return {
      allowed: false,
      segmentsRequested: requested,
      balance,
      reason: `Not enough texts left for this message (${requested} segments needed, ${balance.remaining} remaining).`,
      gateReason: 'insufficient_for_request',
    };
  }

  return {
    allowed: true,
    segmentsRequested: requested,
    balance,
    gateReason: 'under_allowance',
  };
}

export async function recordOutboundSmsUsage(
  supabase: { from: (table: string) => any },
  tenantId: string,
  segments: number,
  description?: string,
  bodyForSegmentFallback?: string,
): Promise<boolean> {
  const fromBody = bodyForSegmentFallback != null ? countSmsSegments(bodyForSegmentFallback) : 0;
  const quantity = Math.max(0, Math.floor(Number(segments) || 0)) || fromBody;
  if (quantity <= 0) return true;

  const logged = await logMeteredUsage(supabase, tenantId, SMS_USAGE_FEATURE_ID, quantity, description || 'Outbound SMS', {
    sectorTag: 'sms_outbound',
  });
  if (logged) {
    try {
      const { observeSmsBalanceAfterUse } = await import('./sms-runout');
      await observeSmsBalanceAfterUse(tenantId, supabase);
    } catch (error: unknown) {
      console.error('[sms] text allowance notice failed', error);
    }
  }
  return logged;
}