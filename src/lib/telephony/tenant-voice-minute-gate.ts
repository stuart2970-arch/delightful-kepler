import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadCurrentPeriodVoiceConsumption,
  loadMonthlyVoiceAllowanceInLedger,
  loadPlanVoiceAllocationInLedger,
  loadPurchasedPackVoiceAllocationInLedger,
  loadRolloverBalance,
} from '@/lib/entitlements';
import { resolveEntitlementCatalogTierId } from '@/lib/billing/plan-tier-catalog';
import { resolveVoiceCatalogLimit } from '@/lib/billing/voice-catalog-limit';
import {
  decideVoiceMinuteGate,
  buildVoiceGateBalance,
  type CatalogLimit,
  type VoiceMinuteGateDecision,
} from '@/lib/telephony/voice-minute-gate';
import {
  runVoiceAutoTopupWithinMs,
  VOICE_AUTO_TOPUP_GATE_TIMEOUT_MS,
} from '@/lib/voice/voice-auto-topup';

export type TenantVoiceMinuteSources = {
  loadBalance: (tenantId: string) => Promise<{ allocated: number; consumed: number; error: string | null }>;
  loadCatalog: (planTier: string) => Promise<{
    row: { limit_value: number | null } | null;
    error: { message: string } | null;
  }>;
  loadPeriodConsumption: (tenantId: string) => Promise<{ consumed: number; error: string | null }>;
  loadPlanVoiceInLedger: (tenantId: string) => Promise<{ quantity: number; error: string | null }>;
  loadPurchasedPackInLedger: (tenantId: string) => Promise<{ quantity: number; error: string | null }>;
  loadMonthlyVoiceInLedger: (tenantId: string) => Promise<{ quantity: number; error: string | null }>;
};

function defaultSources(supabase: SupabaseClient): TenantVoiceMinuteSources {
  return {
    loadBalance: async (tenantId) => {
      const result = await loadRolloverBalance(tenantId, supabase);
      return {
        allocated: result.balance.voice_minutes_allocated,
        consumed: result.balance.voice_minutes_consumed,
        error: result.error,
      };
    },
    loadCatalog: async (planTier) => {
      const catalogTierId = resolveEntitlementCatalogTierId(planTier);
      const { data, error } = await supabase
        .from('tier_entitlements')
        .select('limit_value')
        .eq('tier_id', catalogTierId)
        .eq('feature_id', 'voice_minutes')
        .maybeSingle();
      return { row: data, error };
    },
    loadPeriodConsumption: (tenantId) => loadCurrentPeriodVoiceConsumption(tenantId, supabase),
    loadPlanVoiceInLedger: (tenantId) => loadPlanVoiceAllocationInLedger(tenantId, supabase),
    loadPurchasedPackInLedger: (tenantId) => loadPurchasedPackVoiceAllocationInLedger(tenantId, supabase),
    loadMonthlyVoiceInLedger: (tenantId) => loadMonthlyVoiceAllowanceInLedger(tenantId, supabase),
  };
}

export type TenantVoiceMinuteGateResult = {
  decision: VoiceMinuteGateDecision;
  planTier: string;
  catalogLimit: CatalogLimit;
};

async function evaluateTenantVoiceMinuteGateInner(
  supabase: SupabaseClient,
  tenantId: string,
  planTierInput?: string | null,
  sourceOverrides?: Partial<TenantVoiceMinuteSources>,
  options?: { logPrefix?: string },
): Promise<TenantVoiceMinuteGateResult> {
  const logPrefix = options?.logPrefix;
  const sources: TenantVoiceMinuteSources = { ...defaultSources(supabase), ...sourceOverrides };

  let planTier = planTierInput || 'foundation';
  if (!planTierInput) {
    const { data: tenantData } = await supabase
      .from('tenants')
      .select('plan_tier')
      .eq('id', tenantId)
      .maybeSingle();
    planTier = tenantData?.plan_tier || 'foundation';
  }

  const balanceRead = await sources.loadBalance(tenantId);
  const entitlementRead = await sources.loadCatalog(planTier);
  if (logPrefix && balanceRead.error) {
    console.error(`${logPrefix} usage_ledger read failed for tenant ${tenantId}; allowing the call.`, balanceRead.error);
  }
  if (logPrefix && entitlementRead.error) {
    console.error(
      `${logPrefix} voice allowance read failed for tenant ${tenantId}; allowing the call.`,
      entitlementRead.error.message,
    );
  }
  const catalogLimit: CatalogLimit = resolveVoiceCatalogLimit({
    row: entitlementRead.row ?? null,
    lookupFailed: Boolean(entitlementRead.error),
    planTier,
  });

  let monthlyVoiceInLedger = 0;
  let monthlyReadError: string | null = null;
  if (!balanceRead.error) {
    const monthly = await sources.loadMonthlyVoiceInLedger(tenantId);
    monthlyVoiceInLedger = monthly.quantity;
    monthlyReadError = monthly.error;
    if (logPrefix && monthly.error) {
      console.error(`${logPrefix} monthly voice allowance read failed for tenant ${tenantId}; allowing the call.`, monthly.error);
    }
  }

  let periodError: string | null = null;
  let currentPeriodConsumed = balanceRead.consumed;
  const usesMonthlyWindow = !balanceRead.error && balanceRead.allocated <= 0 && monthlyVoiceInLedger > 0;
  if (!balanceRead.error && ((balanceRead.allocated <= 0 && catalogLimit !== undefined) || usesMonthlyWindow)) {
    const period = await sources.loadPeriodConsumption(tenantId);
    if (period.error) {
      periodError = period.error;
      if (logPrefix) {
        console.error(`${logPrefix} usage_ledger read failed for tenant ${tenantId}; allowing the call.`, period.error);
      }
    } else if (balanceRead.allocated <= 0 || usesMonthlyWindow) {
      currentPeriodConsumed = period.consumed;
    }
  }

  let planVoiceInLedger = 0;
  let purchasedPackInLedger = 0;
  let ledgerSplitError: string | null = null;
  if (!balanceRead.error && balanceRead.allocated > 0) {
    const [planVoice, purchasedPack] = await Promise.all([
      sources.loadPlanVoiceInLedger(tenantId),
      sources.loadPurchasedPackInLedger(tenantId),
    ]);
    planVoiceInLedger = planVoice.quantity;
    purchasedPackInLedger = purchasedPack.quantity;
    ledgerSplitError = planVoice.error || purchasedPack.error;
  }

  const balance =
    balanceRead.error || periodError || ledgerSplitError || monthlyReadError
      ? null
      : buildVoiceGateBalance({
          rolloverAllocated: balanceRead.allocated,
          rolloverConsumed: balanceRead.consumed,
          planMinutes: typeof catalogLimit === 'number' ? catalogLimit : null,
          currentPeriodConsumed,
          catalogLimit,
          planVoiceAllocatedInLedger: planVoiceInLedger,
          purchasedPackAllocationInLedger: purchasedPackInLedger,
          monthlyAllowanceInLedger: monthlyVoiceInLedger,
        });

  const decision = decideVoiceMinuteGate({ balance, catalogLimit });

  return { decision, planTier, catalogLimit };
}

/**
 * Shared voice-minute gate for inbound telephony, the website widget, and web calls.
 * When allowance would block the call, tries one voice auto top-up within a short budget.
 */
export async function evaluateTenantVoiceMinuteGate(
  supabase: SupabaseClient,
  tenantId: string,
  planTierInput?: string | null,
  sourceOverrides?: Partial<TenantVoiceMinuteSources>,
  options?: { logPrefix?: string },
): Promise<TenantVoiceMinuteGateResult> {
  let result = await evaluateTenantVoiceMinuteGateInner(
    supabase,
    tenantId,
    planTierInput,
    sourceOverrides,
    options,
  );
  if (!result.decision.blockedForAllowance) {
    return result;
  }
  try {
    const topup = await runVoiceAutoTopupWithinMs(
      tenantId,
      supabase as unknown as import('@/lib/voice/voice-auto-topup').VoiceAutoTopupLedgerClient,
      VOICE_AUTO_TOPUP_GATE_TIMEOUT_MS,
    );
    if (topup.bought) {
      result = await evaluateTenantVoiceMinuteGateInner(
        supabase,
        tenantId,
        planTierInput,
        sourceOverrides,
        options,
      );
    }
  } catch (error) {
    if (options?.logPrefix) {
      console.error(`${options.logPrefix} voice auto top-up failed for tenant ${tenantId}`, error);
    }
  }
  return result;
}