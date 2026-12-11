/**
 * Inbound voice-minute gate (STYL-197).
 *
 * Allocated and consumed minutes come from the dashboard rolling balance
 * (getRolloverBalance / loadRolloverBalance). Expired allocations and usage
 * outside that window are not counted. With no allocation in the window, the
 * plan catalogue is the allowance. Legacy tiers inherit the Foundation voice cap
 * (STYL-312). A failed entitlement read never blocks the call; a known finite
 * allowance does. At or over allowance the caller hears the
 * holding line below. Final wording is still with the solicitor.
 */

export const INBOUND_MINUTES_EXHAUSTED_MESSAGE =
  "We can't take your call right now. Please contact us through our website or by text message.";

export type CatalogLimit = number | 'unlimited' | null | undefined;

export type VoiceMinuteGateReason =
  | 'under_allowance'
  | 'at_allowance'
  | 'plan_default'
  | 'fail_open';

export type VoiceMinuteGateDecision = {
  allowed: boolean;
  blockedForAllowance: boolean;
  allowanceMinutes: number | null;
  consumedMinutes: number;
  reason: VoiceMinuteGateReason;
};

export type VoiceMinuteBalance = {
  allocated: number;
  consumed: number;
};

/**
 * Purchased minutes use the 3-month rollover on both sides.
 * With no allocation in that window, the plan's monthly minutes are compared
 * with usage in the current calendar month, not with the whole rollover window.
 */
export function resolveVoiceAllowance(input: {
  rolloverAllocated: number;
  rolloverConsumed: number;
  planMinutes: number | null;
  currentPeriodConsumed: number;
  /** plan_voice and invoice_addon grants in usage_ledger for the current period (STYL-308). */
  monthlyAllowanceInLedger?: number;
}): { allocated: number; consumed: number; source: 'rollover' | 'plan_window' } {
  const rolloverAllocated = Number(input.rolloverAllocated || 0);
  const rolloverConsumed = Number(input.rolloverConsumed || 0);
  const monthlyAllowance = Number(input.monthlyAllowanceInLedger || 0);
  if (rolloverAllocated > 0) {
    return {
      allocated: rolloverAllocated + monthlyAllowance,
      consumed: rolloverConsumed,
      source: 'rollover',
    };
  }
  if (monthlyAllowance > 0) {
    return {
      allocated: monthlyAllowance,
      consumed: Number(input.currentPeriodConsumed || 0),
      source: 'plan_window',
    };
  }
  if (input.planMinutes != null && input.planMinutes > 0) {
    return {
      allocated: input.planMinutes,
      consumed: Number(input.currentPeriodConsumed || 0),
      source: 'plan_window',
    };
  }
  return { allocated: 0, consumed: rolloverConsumed, source: 'rollover' };
}

export function catalogLimitFromRow(
  row: { limit_value: number | null } | null,
  lookupFailed: boolean,
): CatalogLimit {
  if (lookupFailed) return undefined;
  if (!row) return null;
  if (row.limit_value === null || row.limit_value === undefined) return 'unlimited';
  return Number(row.limit_value);
}

/**
 * When a purchased pack is in the ledger but plan-included minutes were never
 * granted on checkout, add the catalogue allowance to the pack total (read-only).
 */
export type VoiceGateBalanceInput = {
  rolloverAllocated: number;
  rolloverConsumed: number;
  planMinutes: number | null;
  currentPeriodConsumed: number;
  catalogLimit: CatalogLimit;
  planVoiceAllocatedInLedger: number;
  /** One-off pack purchases (one_off grants), not plan_voice or invoice_addon rows. */
  purchasedPackAllocationInLedger: number;
  monthlyAllowanceInLedger?: number;
};

/**
 * Rolling balance plus plan/pack ledger split — same numbers the inbound gate uses.
 */
export function buildVoiceGateBalance(input: VoiceGateBalanceInput): VoiceMinuteBalance {
  const comparable = resolveVoiceAllowance({
    rolloverAllocated: input.rolloverAllocated,
    rolloverConsumed: input.rolloverConsumed,
    planMinutes: input.planMinutes,
    currentPeriodConsumed: input.currentPeriodConsumed,
    monthlyAllowanceInLedger: input.monthlyAllowanceInLedger,
  });
  return buildVoiceMinuteGateBalance({
    rolloverAllocated: comparable.allocated,
    consumed: comparable.consumed,
    catalogLimit: input.catalogLimit,
    planVoiceAllocatedInLedger: input.planVoiceAllocatedInLedger,
    purchasedPackAllocationInLedger: input.purchasedPackAllocationInLedger,
  });
}

/** Minutes compared against consumption in decideVoiceMinuteGate and dashboard alerts. */
export function voiceGateAllowanceMinutes(
  balance: VoiceMinuteBalance,
  catalogLimit: CatalogLimit,
): number | null {
  if (catalogLimit === undefined || catalogLimit === 'unlimited') return null;
  const allocated = Number(balance.allocated || 0);
  if (catalogLimit === null && allocated <= 0) return 0;
  return allocated <= 0 ? Number(catalogLimit) : allocated;
}

export function resolveVoiceGateAllowance(input: VoiceGateBalanceInput): {
  balance: VoiceMinuteBalance;
  allowanceMinutes: number | null;
} {
  const balance = buildVoiceGateBalance(input);
  return {
    balance,
    allowanceMinutes: voiceGateAllowanceMinutes(balance, input.catalogLimit),
  };
}

export function buildVoiceMinuteGateBalance(input: {
  rolloverAllocated: number;
  consumed: number;
  catalogLimit: CatalogLimit;
  planVoiceAllocatedInLedger: number;
  /** Pack purchases (one_off / invoice_addon grants), not plan_voice rows. */
  purchasedPackAllocationInLedger: number;
}): VoiceMinuteBalance {
  let allocated = Number(input.rolloverAllocated || 0);
  const catalog = input.catalogLimit;
  if (
    allocated > 0
    && typeof catalog === 'number'
    && catalog > 0
    && input.planVoiceAllocatedInLedger <= 0
    && input.purchasedPackAllocationInLedger > 0
  ) {
    allocated += catalog;
  }
  return { allocated, consumed: Number(input.consumed || 0) };
}

export function decideVoiceMinuteGate(input: {
  /** null when the rolling-balance read failed. */
  balance: VoiceMinuteBalance | null;
  /**
   * undefined: entitlement lookup failed.
   * null: no tier_entitlements row.
   * 'unlimited': limit_value is NULL.
   * number: the plan catalogue allowance.
   */
  catalogLimit: CatalogLimit;
}): VoiceMinuteGateDecision {
  if (input.balance === null || input.catalogLimit === undefined) {
    return {
      allowed: true,
      blockedForAllowance: false,
      allowanceMinutes: null,
      consumedMinutes: input.balance?.consumed ?? 0,
      reason: 'fail_open',
    };
  }

  if (input.catalogLimit === 'unlimited') {
    return {
      allowed: true,
      blockedForAllowance: false,
      allowanceMinutes: null,
      consumedMinutes: input.balance.consumed,
      reason: 'under_allowance',
    };
  }

  const consumed = Number(input.balance.consumed || 0);
  const catalog = input.catalogLimit;
  const allowance = voiceGateAllowanceMinutes(input.balance, catalog);

  if (allowance === 0 && catalog === null && Number(input.balance.allocated || 0) <= 0) {
    return {
      allowed: false,
      blockedForAllowance: true,
      allowanceMinutes: 0,
      consumedMinutes: consumed,
      reason: 'at_allowance',
    };
  }

  if (allowance === null) {
    return {
      allowed: true,
      blockedForAllowance: false,
      allowanceMinutes: null,
      consumedMinutes: consumed,
      reason: 'under_allowance',
    };
  }

  const atAllowance = consumed >= allowance;

  if (atAllowance) {
    return {
      allowed: false,
      blockedForAllowance: true,
      allowanceMinutes: allowance,
      consumedMinutes: consumed,
      reason: 'at_allowance',
    };
  }

  const usedPlanDefault = Number(input.balance.allocated || 0) <= 0;
  return {
    allowed: true,
    blockedForAllowance: false,
    allowanceMinutes: allowance,
    consumedMinutes: consumed,
    reason: usedPlanDefault && consumed === 0 ? 'plan_default' : 'under_allowance',
  };
}
