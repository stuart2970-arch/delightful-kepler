import { createClient } from '@supabase/supabase-js';
import { computeKnowledgeItemsLimit } from './billing/bolt-on';
import {
  foundationVoiceMinutesCap,
  resolveEntitlementCatalogTierId,
} from './billing/plan-tier-catalog';
import { resolveVoiceCatalogLimit } from './billing/voice-catalog-limit';
import {
  buildVoiceGateBalance,
  resolveVoiceGateAllowance,
  type CatalogLimit,
} from './telephony/voice-minute-gate';
import { PLAN_VOICE_PREFIX } from './billing/credit-grant-keys';
import {
  isMonthlyAllowanceSectorTag,
  isPurchasedPackSectorTag,
  resolveAllocationExpiresAt,
} from './billing/credit-allocation-policy';
import { usageAlertLevel, type UsageAlertLevel } from './usage-alerts';

export { USAGE_ALERT_LIMIT_PERCENT, USAGE_ALERT_WARNING_PERCENT, usageAlertLevel } from './usage-alerts';
export type { UsageAlertLevel } from './usage-alerts';

/**
 * Label shown on usage meters, limit banners, and the entitlements table.
 * Feature ids such as knowledge_data_chunks stay as stored identifiers.
 */
export function customerFeatureLabel(featureId: string, storedName?: string | null): string {
  const name = (storedName || '').trim();
  const saysChunks = /\bchunks?\b/i.test(name);
  if (featureId === 'knowledge_data_chunks' && (!name || saysChunks)) {
    return 'Knowledge Items';
  }
  if (saysChunks) return 'Knowledge Items';
  return name;
}

// =========================================================================
// Admin Client
// =========================================================================
export function createAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing Supabase admin credentials');
  }
  return createClient(supabaseUrl, serviceRoleKey);
}

// =========================================================================
// Types
// =========================================================================
export type EntitlementCheckResult = {
  allowed: boolean;
  error?: string;
  limit?: number;
  currentUsage?: number;
  remaining?: number;
};

export type ChannelFlags = {
  has_landline: boolean;
  has_mobile: boolean;
  has_whatsapp: boolean;
  has_google_calendar: boolean;
  has_microsoft_calendar: boolean;
};

export type ActiveAddon = {
  id: string;
  addon_catalog_id: string;
  name: string;
  category: string;
  monthly_price_pence: number;
  included_voice_minutes: number;
  included_sms: number;
  included_messages: number;
  included_data_chunks: number;
  is_active: boolean;
  activated_at: string;
};

export type RolloverBalance = {
  voice_minutes_allocated: number;
  voice_minutes_consumed: number;
  voice_minutes_remaining: number;
  sms_allocated: number;
  sms_consumed: number;
  sms_remaining: number;
};

export type CapacityThreshold = {
  featureId: string;
  featureName: string;
  percentUsed: number;
  currentUsage: number;
  limit: number;
  alertLevel: UsageAlertLevel;
  /** Chat messages have no bolt-on. The alert opens the plan and usage page. */
  upgradeAction: 'addon' | 'plan';
  upgradeCategory: string;
  upgradeAddonId: string;
  upgradeAddonName: string;
  upgradePricePence: number;
};

/** Feature id the chat allowance checker and the dashboard usage alert already read. */
export const CHAT_MESSAGE_FEATURE_ID = 'message_allowance';

/**
 * Voice consumption is stored as voice_minutes. Older Vapi rows used
 * vapi_voice_minutes (and voice_agent_minutes_web). All three count as
 * minutes used so the dashboard balance and capacity alerts see them.
 * Allocations stay on voice_minutes.
 */
export const VOICE_CONSUMPTION_FEATURE_IDS = [
  'voice_minutes',
  'vapi_voice_minutes',
  'voice_agent_minutes_web',
] as const;

export const VOICE_USAGE_FEATURE_ID = 'voice_minutes';
export const SMS_USAGE_FEATURE_ID = 'sms_messages';

export type SmsMeteringBalance = {
  allocated: number;
  consumed: number;
  remaining: number;
};

/**
 * Total SMS allowance: mobile bolt-on monthly ledger grants plus purchased packs (STYL-463 / STYL-457 parity).
 */
export function resolveSmsAllowance(input: {
  packAllocated: number;
  packConsumed: number;
  monthlyAllowanceInLedger: number;
  addonCatalogLimit: number;
  currentPeriodConsumed: number;
}): SmsMeteringBalance {
  const packAllocated = Number(input.packAllocated || 0);
  const monthlyAllowance = Number(input.monthlyAllowanceInLedger || 0);
  const addonCatalogLimit = Number(input.addonCatalogLimit || 0);

  let allocated = 0;
  let consumed = 0;

  if (packAllocated > 0) {
    allocated = packAllocated + monthlyAllowance;
    consumed = Number(input.packConsumed || 0);
  } else if (monthlyAllowance > 0) {
    allocated = monthlyAllowance;
    consumed = Number(input.currentPeriodConsumed || 0);
  } else if (addonCatalogLimit > 0) {
    allocated = addonCatalogLimit;
    consumed = Number(input.currentPeriodConsumed || 0);
  } else {
    allocated = 0;
    consumed = packAllocated > 0 ? Number(input.packConsumed || 0) : Number(input.currentPeriodConsumed || 0);
  }

  const remaining = Math.max(0, allocated - consumed);
  return { allocated, consumed, remaining };
}

export function isVoiceConsumptionFeature(featureId: string | null | undefined): boolean {
  return (
    featureId === 'voice_minutes' ||
    featureId === 'vapi_voice_minutes' ||
    featureId === 'voice_agent_minutes_web'
  );
}

export function sumVoiceConsumption(
  rows: Array<{ feature_id?: string | null; quantity?: number | null }> | null,
): number {
  if (!rows) return 0;
  return rows.reduce((sum, row) => {
    if (!isVoiceConsumptionFeature(row.feature_id)) return sum;
    return sum + Number(row.quantity || 0);
  }, 0);
}

// Feature ID mapping for bolt-on categories
const FEATURE_TO_UPGRADE_MAP: Record<string, { category: string; addonId: string; defaultName: string }> = {
  voice_minutes: { category: 'voice_pack', addonId: 'voice_pack_20', defaultName: 'Voice Minutes Pack' },
  sms_messages: { category: 'sms_pack', addonId: 'sms_pack_100', defaultName: 'SMS Text Pack' },
  knowledge_data_chunks: { category: 'data_pack', addonId: 'data_pack_500', defaultName: 'Extra Knowledge' },
  whatsapp_messages: { category: 'whatsapp', addonId: 'whatsapp_addon', defaultName: 'WhatsApp (Add-on)' },
  google_calendar: { category: 'google_calendar', addonId: 'google_calendar_addon', defaultName: 'Google Calendar Integration' },
  microsoft_calendar: { category: 'microsoft_calendar', addonId: 'microsoft_calendar_addon', defaultName: 'Microsoft Outlook Calendar Integration' },
};

// =========================================================================
// Channel Flags
// =========================================================================
export async function getTenantChannelFlags(tenantId: string): Promise<ChannelFlags> {
  const supabase = createAdminClient();
  const { data: tenant } = await supabase
    .from('tenants')
    .select('has_landline, has_mobile, has_whatsapp, has_google_calendar, has_microsoft_calendar')
    .eq('id', tenantId)
    .single();

  return {
    has_landline: tenant?.has_landline ?? false,
    has_mobile: tenant?.has_mobile ?? false,
    has_whatsapp: tenant?.has_whatsapp ?? false,
    has_google_calendar: tenant?.has_google_calendar ?? false,
    has_microsoft_calendar: tenant?.has_microsoft_calendar ?? false,
  };
}

// =========================================================================
// Active Add-ons
// =========================================================================
export async function getTenantActiveAddons(tenantId: string): Promise<ActiveAddon[]> {
  const supabase = createAdminClient();
  const { data: addons } = await supabase
    .from('tenant_active_addons')
    .select(`
      id,
      addon_catalog_id,
      is_active,
      activated_at,
      addon_catalog (
        name,
        category,
        monthly_price_pence,
        included_voice_minutes,
        included_sms,
        included_messages,
        included_data_chunks
      )
    `)
    .eq('tenant_id', tenantId)
    .eq('is_active', true);

  if (!addons) return [];

  return addons.map((a: any) => ({
    id: a.id,
    addon_catalog_id: a.addon_catalog_id,
    name: a.addon_catalog?.name || '',
    category: a.addon_catalog?.category || '',
    monthly_price_pence: a.addon_catalog?.monthly_price_pence || 0,
    included_voice_minutes: a.addon_catalog?.included_voice_minutes || 0,
    included_sms: a.addon_catalog?.included_sms || 0,
    included_messages: a.addon_catalog?.included_messages || 0,
    included_data_chunks: a.addon_catalog?.included_data_chunks || 0,
    is_active: a.is_active,
    activated_at: a.activated_at,
  }));
}

// =========================================================================
// 3-Month Rolling Balance (Voice Minutes & SMS)
// =========================================================================
const EMPTY_ROLLOVER: RolloverBalance = {
  voice_minutes_allocated: 0,
  voice_minutes_consumed: 0,
  voice_minutes_remaining: 0,
  sms_allocated: 0,
  sms_consumed: 0,
  sms_remaining: 0,
};

/**
 * One rolling-balance read for purchased packs (one_off grants). Monthly plan and
 * subscription bolt-on allowances are not rolled into this total (STYL-308).
 * Voice consumption in the three-month window includes voice_minutes,
 * vapi_voice_minutes and voice_agent_minutes_web.
 */
export async function loadRolloverBalance(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
): Promise<{ balance: RolloverBalance; error: string | null }> {
  const now = new Date();
  const threeMonthsAgo = new Date(now);
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

  const allocationsResult = await supabase
    .from('usage_ledger')
    .select('feature_id, quantity, sector_tag')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'allocation')
    .in('feature_id', ['voice_minutes', 'sms_messages'])
    .gte('expires_at', now.toISOString())
    .gte('billing_period_start', threeMonthsAgo.toISOString());

  const consumptionsResult = await supabase
    .from('usage_ledger')
    .select('feature_id, quantity')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'consumption')
    .in('feature_id', [...VOICE_CONSUMPTION_FEATURE_IDS, 'sms_messages'])
    .gte('recorded_at', threeMonthsAgo.toISOString());

  const readError = allocationsResult?.error || consumptionsResult?.error;
  if (readError) {
    return {
      balance: { ...EMPTY_ROLLOVER },
      error: readError.message || 'usage_ledger read failed',
    };
  }

  const sumByFeature = (rows: any[] | null, featureId: string): number => {
    if (!rows) return 0;
    return rows
      .filter(r => r.feature_id === featureId)
      .reduce((sum, r) => sum + Number(r.quantity || 0), 0);
  };

  const packAllocations = (allocationsResult?.data ?? []).filter((row: { sector_tag?: string | null }) =>
    isPurchasedPackSectorTag(row.sector_tag),
  );
  const consumptions = consumptionsResult?.data ?? null;
  const voiceAllocated = sumByFeature(packAllocations, 'voice_minutes');
  const voiceConsumed = sumVoiceConsumption(consumptions);
  const smsAllocated = sumByFeature(packAllocations, 'sms_messages');
  const smsConsumed = sumByFeature(consumptions, 'sms_messages');

  return {
    balance: {
      voice_minutes_allocated: voiceAllocated,
      voice_minutes_consumed: voiceConsumed,
      voice_minutes_remaining: Math.max(0, voiceAllocated - voiceConsumed),
      sms_allocated: smsAllocated,
      sms_consumed: smsConsumed,
      sms_remaining: Math.max(0, smsAllocated - smsConsumed),
    },
    error: null,
  };
}

export async function getRolloverBalance(tenantId: string): Promise<RolloverBalance> {
  const { balance } = await loadRolloverBalance(tenantId);
  return balance;
}

/** Voice minutes used since the first of the current month. Same feature ids as the rollover. */
/** Sum of plan-included voice allocations written to usage_ledger this calendar month. */
export async function loadPurchasedPackVoiceAllocationInLedger(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ quantity: number; error: string | null }> {
  const threeMonthsAgo = new Date(now);
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  const result = await supabase
    .from('usage_ledger')
    .select('quantity, sector_tag')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'allocation')
    .eq('feature_id', 'voice_minutes')
    .gte('expires_at', now.toISOString())
    .gte('billing_period_start', threeMonthsAgo.toISOString());
  if (result?.error) {
    return { quantity: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  const quantity = (result?.data ?? []).reduce((sum: number, row: { quantity?: number | null; sector_tag?: string | null }) => {
    if (!isPurchasedPackSectorTag(row.sector_tag)) return sum;
    return sum + Number(row.quantity || 0);
  }, 0);
  return { quantity, error: null };
}

export async function loadPurchasedPackSmsAllocationInLedger(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ quantity: number; error: string | null }> {
  const threeMonthsAgo = new Date(now);
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  const result = await supabase
    .from('usage_ledger')
    .select('quantity, sector_tag')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'allocation')
    .eq('feature_id', SMS_USAGE_FEATURE_ID)
    .gte('expires_at', now.toISOString())
    .gte('billing_period_start', threeMonthsAgo.toISOString());
  if (result?.error) {
    return { quantity: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  const quantity = (result?.data ?? []).reduce((sum: number, row: { quantity?: number | null; sector_tag?: string | null }) => {
    if (!isPurchasedPackSectorTag(row.sector_tag)) return sum;
    return sum + Number(row.quantity || 0);
  }, 0);
  return { quantity, error: null };
}

export async function loadMonthlySmsAllowanceInLedger(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ quantity: number; error: string | null }> {
  const result = await supabase
    .from('usage_ledger')
    .select('quantity, sector_tag')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'allocation')
    .eq('feature_id', SMS_USAGE_FEATURE_ID)
    .gte('expires_at', now.toISOString());
  if (result?.error) {
    return { quantity: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  const quantity = (result?.data ?? []).reduce((sum: number, row: { quantity?: number | null; sector_tag?: string | null }) => {
    if (!isMonthlyAllowanceSectorTag(row.sector_tag)) return sum;
    return sum + Number(row.quantity || 0);
  }, 0);
  return { quantity, error: null };
}

export async function loadMonthlyVoiceAllowanceInLedger(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ quantity: number; error: string | null }> {
  const result = await supabase
    .from('usage_ledger')
    .select('quantity, sector_tag')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'allocation')
    .eq('feature_id', 'voice_minutes')
    .gte('expires_at', now.toISOString());
  if (result?.error) {
    return { quantity: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  const quantity = (result?.data ?? []).reduce((sum: number, row: { quantity?: number | null; sector_tag?: string | null }) => {
    if (!isMonthlyAllowanceSectorTag(row.sector_tag)) return sum;
    return sum + Number(row.quantity || 0);
  }, 0);
  return { quantity, error: null };
}

export async function loadPlanVoiceAllocationInLedger(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ quantity: number; error: string | null }> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const result = await supabase
    .from('usage_ledger')
    .select('quantity')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'allocation')
    .eq('feature_id', 'voice_minutes')
    .like('sector_tag', `${PLAN_VOICE_PREFIX}%`)
    .gte('recorded_at', start.toISOString());
  if (result?.error) {
    return { quantity: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  const quantity = (result?.data ?? []).reduce(
    (sum: number, row: { quantity?: number | null }) => sum + Number(row.quantity || 0),
    0,
  );
  return { quantity, error: null };
}

export type TenantVoiceGateAllowanceSnapshot = {
  balance: { allocated: number; consumed: number };
  allowanceMinutes: number | null;
  consumed: number;
};

/**
 * Voice allowance and consumption aligned with evaluateTenantVoiceMinuteGate / dashboard meters.
 */
export async function loadTenantVoiceGateAllowance(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
): Promise<{ ok: true; snapshot: TenantVoiceGateAllowanceSnapshot } | { ok: false; error: string }> {
  const balanceRead = await loadRolloverBalance(tenantId, supabase);
  if (balanceRead.error) {
    return { ok: false, error: balanceRead.error };
  }

  const { data: tenant } = await supabase.from('tenants').select('plan_tier').eq('id', tenantId).maybeSingle();
  const planTier = tenant?.plan_tier || 'foundation';
  const catalogTierId = resolveEntitlementCatalogTierId(planTier);
  const { data: tierEnt, error: tierEntError } = await supabase
    .from('tier_entitlements')
    .select('limit_value')
    .eq('tier_id', catalogTierId)
    .eq('feature_id', 'voice_minutes')
    .maybeSingle();
  const catalogLimit: CatalogLimit = resolveVoiceCatalogLimit({
    row: tierEnt ?? null,
    lookupFailed: Boolean(tierEntError),
    planTier,
  });

  const monthlyVoiceRead = await loadMonthlyVoiceAllowanceInLedger(tenantId, supabase);
  if (monthlyVoiceRead.error) {
    return { ok: false, error: monthlyVoiceRead.error };
  }

  let currentPeriodConsumed = balanceRead.balance.voice_minutes_consumed;
  const usesMonthlyWindow =
    balanceRead.balance.voice_minutes_allocated <= 0 && monthlyVoiceRead.quantity > 0;
  if ((balanceRead.balance.voice_minutes_allocated <= 0 && catalogLimit !== undefined) || usesMonthlyWindow) {
    const period = await loadCurrentPeriodVoiceConsumption(tenantId, supabase);
    if (period.error) {
      return { ok: false, error: period.error };
    }
    if (balanceRead.balance.voice_minutes_allocated <= 0 || usesMonthlyWindow) {
      currentPeriodConsumed = period.consumed;
    }
  }

  const planMinutes = typeof catalogLimit === 'number' ? catalogLimit : null;
  let planVoiceInLedger = 0;
  let purchasedPackInLedger = 0;
  if (balanceRead.balance.voice_minutes_allocated > 0) {
    const [planVoice, purchasedPack] = await Promise.all([
      loadPlanVoiceAllocationInLedger(tenantId, supabase),
      loadPurchasedPackVoiceAllocationInLedger(tenantId, supabase),
    ]);
    if (planVoice.error || purchasedPack.error) {
      return { ok: false, error: planVoice.error || purchasedPack.error || 'usage_ledger read failed' };
    }
    planVoiceInLedger = planVoice.quantity;
    purchasedPackInLedger = purchasedPack.quantity;
  }

  const resolved = resolveVoiceGateAllowance({
    rolloverAllocated: balanceRead.balance.voice_minutes_allocated,
    rolloverConsumed: balanceRead.balance.voice_minutes_consumed,
    planMinutes,
    currentPeriodConsumed,
    catalogLimit,
    planVoiceAllocatedInLedger: planVoiceInLedger,
    purchasedPackAllocationInLedger: purchasedPackInLedger,
    monthlyAllowanceInLedger: monthlyVoiceRead.quantity,
  });

  return {
    ok: true,
    snapshot: {
      balance: resolved.balance,
      allowanceMinutes: resolved.allowanceMinutes,
      consumed: resolved.balance.consumed,
    },
  };
}

export async function loadCurrentPeriodVoiceConsumption(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ consumed: number; error: string | null }> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const result = await supabase
    .from('usage_ledger')
    .select('feature_id, quantity')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'consumption')
    .in('feature_id', [...VOICE_CONSUMPTION_FEATURE_IDS])
    .gte('recorded_at', start.toISOString());
  if (result?.error) {
    return { consumed: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  return { consumed: sumVoiceConsumption(result?.data ?? null), error: null };
}

export async function loadCurrentPeriodSmsConsumption(
  tenantId: string,
  supabase: { from: (table: string) => any } = createAdminClient(),
  now = new Date(),
): Promise<{ consumed: number; error: string | null }> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const result = await supabase
    .from('usage_ledger')
    .select('feature_id, quantity')
    .eq('tenant_id', tenantId)
    .eq('usage_type', 'consumption')
    .in('feature_id', ['sms_messages', 'sms', 'sms_marketing', 'messaging_sms'])
    .gte('recorded_at', start.toISOString());
  if (result?.error) {
    return { consumed: 0, error: result.error.message || 'usage_ledger read failed' };
  }
  const rows = result?.data ?? [];
  return {
    consumed: rows.reduce((sum: number, row: { quantity?: number | null }) => sum + Number(row.quantity || 0), 0),
    error: null,
  };
}

// =========================================================================
// Effective Limit (Modular Bolt-On Evaluation)
// =========================================================================
export async function getTenantEffectiveLimit(tenantId: string, featureId: string): Promise<number | null> {
  const supabase = createAdminClient();
  const isKnowledgeFeature =
    featureId === 'knowledge_data_chunks' || featureId === 'data_chunks_addon';

  // 1. Check if an explicit tenant-level override exists (Grandfathering protection)
  const { data: override } = await supabase
    .from('tenant_feature_overrides')
    .select('override_limit_value')
    .eq('tenant_id', tenantId)
    .eq('feature_id', featureId)
    .maybeSingle();

  if (override && !isKnowledgeFeature) {
    return override.override_limit_value;
  }

  // 2. Check active bolt-on add-ons from addon_catalog
  const { data: addons } = await supabase
    .from('tenant_active_addons')
    .select('addon_catalog_id, addon_catalog(category, included_voice_minutes, included_sms, included_messages, included_data_chunks)')
    .eq('tenant_id', tenantId)
    .eq('is_active', true);

  let addonBonus = 0;
  if (addons && addons.length > 0) {
    for (const addon of addons) {
      const catalog = (addon as any).addon_catalog;
      if (!catalog) continue;

      switch (featureId) {
        case 'voice_minutes':
        case 'vapi_voice_minutes':
        case 'voice_agent_minutes_web':
          addonBonus += catalog.included_voice_minutes || 0;
          break;
        case 'sms_messages':
        case 'sms':
        case 'sms_marketing':
        case 'messaging_sms':
          addonBonus += catalog.included_sms || 0;
          break;
        case 'whatsapp_messages':
        case 'whatsapp_omni':
          addonBonus += catalog.included_messages || 0;
          break;
        case 'knowledge_data_chunks':
        case 'data_chunks_addon':
          addonBonus += catalog.included_data_chunks || 0;
          break;
        case 'google_calendar':
        case 'calendar_booking':
          if (catalog.category === 'google_calendar' || addon.addon_catalog_id === 'google_calendar_addon') {
            addonBonus += 1;
          }
          break;
        case 'microsoft_calendar':
          if (catalog.category === 'microsoft_calendar' || addon.addon_catalog_id === 'microsoft_calendar_addon') {
            addonBonus += 1;
          }
          break;
      }
    }
  }

  // Also check legacy tenant_active_addons with feature_id (backward compat)
  const { data: legacyAddons } = await supabase
    .from('tenant_active_addons')
    .select('quantity')
    .eq('tenant_id', tenantId)
    .eq('feature_id', featureId)
    .is('addon_catalog_id', null);

  const legacyBonus = legacyAddons?.reduce((acc, curr) => acc + (curr.quantity || 0), 0) || 0;
  addonBonus += legacyBonus;

  // 3. Fall back to base subscription tier entitlements
  const { data: tenant } = await supabase
    .from('tenants')
    .select('plan_tier, is_active, trial_ends_at')
    .eq('id', tenantId)
    .single();

  // If tenant is marked inactive (unpaid / paused), block feature volume
  if (tenant && tenant.is_active === false) {
    if (tenant.trial_ends_at && new Date(tenant.trial_ends_at) < new Date()) {
      return 0;
    }
    return 0;
  }

  if (isKnowledgeFeature) {
    const knowledgeAddons = (addons || []).map((addon) => {
      const catalog = (addon as { addon_catalog?: { category?: string; included_data_chunks?: number } }).addon_catalog;
      return {
        category: catalog?.category,
        addon_catalog_id: addon.addon_catalog_id,
        included_data_chunks: catalog?.included_data_chunks,
        quantity: 1,
        is_active: true,
      };
    });
    const lookupFeatureId = 'knowledge_data_chunks';
    const catalogTierId = resolveEntitlementCatalogTierId(tenant?.plan_tier || 'foundation');
    const { data: entitlement } = await supabase
      .from('tier_entitlements')
      .select('limit_value')
      .eq('tier_id', catalogTierId)
      .eq('feature_id', lookupFeatureId)
      .maybeSingle();
    return computeKnowledgeItemsLimit({
      overrideLimit: override?.override_limit_value,
      hasKnowledgeOverride: Boolean(override),
      entitlements: [{ feature_id: lookupFeatureId, limit_value: entitlement?.limit_value ?? null }],
      addons: knowledgeAddons,
    });
  }

  // Normalize feature_id for shared pool lookups
  let lookupFeatureId = featureId;
  if (featureId === 'vapi_voice_minutes' || featureId === 'voice_agent_minutes_web') {
    lookupFeatureId = 'voice_minutes';
  }
  if (featureId === 'sms' || featureId === 'sms_marketing' || featureId === 'messaging_sms') {
    lookupFeatureId = 'sms_messages';
  }
  if (featureId === 'whatsapp_omni') {
    lookupFeatureId = 'whatsapp_messages';
  }

  const catalogTierId = resolveEntitlementCatalogTierId(tenant?.plan_tier || 'foundation');
  const { data: entitlement } = await supabase
    .from('tier_entitlements')
    .select('limit_value')
    .eq('tier_id', catalogTierId)
    .eq('feature_id', lookupFeatureId)
    .maybeSingle();

  if (!entitlement) {
    if (lookupFeatureId === 'voice_minutes') {
      const cap = foundationVoiceMinutesCap();
      return cap + addonBonus;
    }
    return addonBonus > 0 ? addonBonus : 0;
  }

  const baseLimit = entitlement.limit_value;

  if (lookupFeatureId === 'voice_minutes') {
    const cap = resolveVoiceCatalogLimit({
      row: entitlement,
      lookupFailed: false,
      planTier: tenant?.plan_tier || 'foundation',
    });
    if (typeof cap === 'number') return cap + addonBonus;
    return addonBonus > 0 ? addonBonus : 0;
  }

  // If base limit is null (unlimited), it stays unlimited for non-voice features.
  if (baseLimit === null) return null;
  return baseLimit + addonBonus;
}

// =========================================================================
// Feature Entitlement Check (with rolling window for voice/SMS)
// =========================================================================
export async function checkFeatureEntitlement(
  dbClient: any,
  tenantId: string,
  featureId: string,
  requestedVolume: number = 1
): Promise<EntitlementCheckResult> {
  const limit = await getTenantEffectiveLimit(tenantId, featureId);
  if (limit === 0) {
    return { allowed: false, error: 'Feature not included in your plan.', limit: 0, currentUsage: 0 };
  }
  if (limit === null) {
    return { allowed: true };
  }

  // For voice and SMS features, use 3-month rolling window
  const rollingFeatures = ['voice_minutes', 'vapi_voice_minutes', 'voice_agent_minutes_web', 'sms_messages', 'sms', 'sms_marketing', 'messaging_sms'];
  const isRolling = rollingFeatures.includes(featureId);

  let currentUsage = 0;

  if (isRolling) {
    // Use rollover balance for voice/SMS
    const balance = await getRolloverBalance(tenantId);
    const normalizedId = (featureId === 'voice_minutes' || featureId === 'vapi_voice_minutes' || featureId === 'voice_agent_minutes_web')
      ? 'voice' : 'sms';

    if (normalizedId === 'voice') {
      currentUsage = balance.voice_minutes_consumed;
      let effectiveLimit = balance.voice_minutes_allocated > 0 ? balance.voice_minutes_allocated : limit;
      if (balance.voice_minutes_allocated > 0) {
        const rollingClient = dbClient ?? createAdminClient();
        const { data: tenantRow } = await rollingClient
          .from('tenants')
          .select('plan_tier')
          .eq('id', tenantId)
          .maybeSingle();
        const catalogTierId = resolveEntitlementCatalogTierId(tenantRow?.plan_tier || 'foundation');
        const { data: tierEnt } = await rollingClient
          .from('tier_entitlements')
          .select('limit_value')
          .eq('tier_id', catalogTierId)
          .eq('feature_id', 'voice_minutes')
          .maybeSingle();
        const catalogLimit = resolveVoiceCatalogLimit({
          row: tierEnt ?? null,
          lookupFailed: false,
          planTier: tenantRow?.plan_tier || 'foundation',
        });
        const [planVoice, purchasedPack] = await Promise.all([
          loadPlanVoiceAllocationInLedger(tenantId, rollingClient),
          loadPurchasedPackVoiceAllocationInLedger(tenantId, rollingClient),
        ]);
        const gateBalance = buildVoiceGateBalance({
          rolloverAllocated: balance.voice_minutes_allocated,
          rolloverConsumed: balance.voice_minutes_consumed,
          planMinutes: typeof catalogLimit === 'number' ? catalogLimit : null,
          currentPeriodConsumed: currentUsage,
          catalogLimit,
          planVoiceAllocatedInLedger: planVoice.quantity,
          purchasedPackAllocationInLedger: purchasedPack.quantity,
        });
        effectiveLimit = gateBalance.allocated;
      }
      if (currentUsage + requestedVolume > effectiveLimit) {
        return {
          allowed: false,
          limit: effectiveLimit,
          currentUsage,
          error: `Voice minutes quota exceeded. Allocated: ${effectiveLimit}. Used: ${currentUsage}.`
        };
      }
      return { allowed: true, limit: effectiveLimit, currentUsage };
    } else {
      const smsClient = dbClient ?? createAdminClient();
      const [monthlySms, periodSms] = await Promise.all([
        loadMonthlySmsAllowanceInLedger(tenantId, smsClient),
        loadCurrentPeriodSmsConsumption(tenantId, smsClient),
      ]);
      if (monthlySms.error || periodSms.error) {
        return { allowed: true };
      }
      const smsBalance = resolveSmsAllowance({
        packAllocated: balance.sms_allocated,
        packConsumed: balance.sms_consumed,
        monthlyAllowanceInLedger: monthlySms.quantity,
        addonCatalogLimit: limit == null ? 0 : Number(limit),
        currentPeriodConsumed: periodSms.consumed,
      });
      currentUsage = smsBalance.consumed;
      const effectiveLimit = smsBalance.allocated;
      if (effectiveLimit <= 0) {
        return {
          allowed: false,
          limit: 0,
          currentUsage,
          error: 'Feature not included in your plan.',
        };
      }
      if (currentUsage + requestedVolume > effectiveLimit) {
        return {
          allowed: false,
          limit: effectiveLimit,
          currentUsage,
          remaining: Math.max(0, effectiveLimit - currentUsage),
          error: `SMS quota exceeded. Allocated: ${effectiveLimit}. Used: ${currentUsage}.`,
        };
      }
      return {
        allowed: true,
        limit: effectiveLimit,
        currentUsage,
        remaining: Math.max(0, effectiveLimit - currentUsage),
      };
    }
  }

  // Special handling for knowledge_data_chunks: count real stored rows in document_chunks per tenant
  if (featureId === 'knowledge_data_chunks' || featureId === 'data_chunks_addon') {
    const adminSupabase = createAdminClient();
    const queryClient = dbClient || adminSupabase;
    const { count } = await queryClient
      .from('document_chunks')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenantId);

    currentUsage = typeof count === 'number' ? count : 0;
    const remaining = Math.max(0, limit - currentUsage);

    if (currentUsage + requestedVolume > limit) {
      return {
        allowed: false,
        limit,
        currentUsage,
        remaining,
        error: `Knowledge items limit reached. Your plan allows ${limit} items (currently using ${currentUsage}, ${remaining} remaining). Adding ${requestedVolume} more would exceed your limit.`
      };
    }

    return { allowed: true, limit, currentUsage, remaining };
  }

  // Standard monthly window for non-rolling features
  const firstDay = new Date();
  firstDay.setDate(1);
  firstDay.setHours(0, 0, 0, 0);

  const { data: usageRows } = await dbClient
    .from('usage_ledger')
    .select('quantity')
    .eq('tenant_id', tenantId)
    .eq('feature_id', featureId)
    .gte('recorded_at', firstDay.toISOString());

  currentUsage = usageRows ? usageRows.reduce((sum: number, r: any) => sum + Number(r.quantity), 0) : 0;

  if (currentUsage + requestedVolume > limit) {
    return {
      allowed: false,
      limit,
      currentUsage,
      error: `Quota exceeded. Limit: ${limit}. Used: ${currentUsage}.`
    };
  }

  return { allowed: true, limit, currentUsage };
}

// =========================================================================
// Capacity threshold checker (80% warning, 100% limit)
// Points users to bolt-on upgrades (not percentage-based tier upgrades)
// =========================================================================
export async function checkCapacityThresholds(
  tenantId: string
): Promise<CapacityThreshold[]> {
  const thresholds: CapacityThreshold[] = [];

  const meteredFeatures = [
    { id: 'knowledge_data_chunks', name: 'Knowledge Items' },
    { id: 'voice_minutes', name: 'Shared Voice Minutes' },
    { id: 'sms_messages', name: 'SMS Messages' },
    { id: 'message_allowance', name: 'Monthly Chat Conversations' },
    { id: 'whatsapp_messages', name: 'WhatsApp Messages' },
  ];

  const supabase = createAdminClient();
  const now = new Date();
  const firstDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  // Query addon_catalog dynamically for up-to-date pricing
  const { data: catalogAddons } = await supabase
    .from('addon_catalog')
    .select('id, name, monthly_price_pence');
  const catalogMap = new Map((catalogAddons || []).map((a: any) => [a.id, a]));

  for (const feature of meteredFeatures) {
    let limit = await getTenantEffectiveLimit(tenantId, feature.id);
    let currentUsage = 0;

    if (feature.id === 'voice_minutes') {
      const gate = await loadTenantVoiceGateAllowance(tenantId, supabase);
      if (!gate.ok || gate.snapshot.allowanceMinutes === null) continue;
      limit = gate.snapshot.allowanceMinutes;
      currentUsage = gate.snapshot.consumed;
      if (limit <= 0) continue;
    } else if (limit === null || limit === 0) {
      continue;
    }

    if (feature.id === 'sms_messages') {
      const balance = await getRolloverBalance(tenantId);
      const [monthlySms, periodSms] = await Promise.all([
        loadMonthlySmsAllowanceInLedger(tenantId, supabase),
        loadCurrentPeriodSmsConsumption(tenantId, supabase),
      ]);
      const catalogCap = limit == null ? 0 : Number(limit);
      const smsBalance = resolveSmsAllowance({
        packAllocated: balance.sms_allocated,
        packConsumed: balance.sms_consumed,
        monthlyAllowanceInLedger: monthlySms.quantity,
        addonCatalogLimit: catalogCap,
        currentPeriodConsumed: periodSms.consumed,
      });
      limit = smsBalance.allocated;
      currentUsage = smsBalance.consumed;
      if (limit <= 0) continue;
    } else if (feature.id === 'whatsapp_messages') {
      const { loadTenantWhatsAppAllowance } = await import('@/lib/whatsapp/whatsapp-allowance');
      const snapshot = await loadTenantWhatsAppAllowance(tenantId, supabase);
      if (!snapshot.ok || snapshot.balance.allocated <= 0) continue;
      limit = snapshot.balance.allocated;
      currentUsage = snapshot.balance.consumed;
    } else if (feature.id !== 'voice_minutes') {
      // Standard monthly count
      const { data: usageRows } = await supabase
        .from('usage_ledger')
        .select('quantity')
        .eq('tenant_id', tenantId)
        .eq('feature_id', feature.id)
        .gte('recorded_at', firstDay.toISOString());

      currentUsage = usageRows
        ? usageRows.reduce((sum: number, r: any) => sum + Number(r.quantity || 0), 0)
        : 0;

      // For knowledge_data_chunks, count actual chunks in document_chunks
      if (feature.id === 'knowledge_data_chunks') {
        const { count } = await supabase
          .from('document_chunks')
          .select('*', { count: 'exact', head: true })
          .eq('tenant_id', tenantId);
        currentUsage = count || 0;
      }
    }

    const percentUsed = Math.round((currentUsage / limit) * 100);
    const alertLevel = usageAlertLevel(percentUsed);

    if (alertLevel !== 'none') {
      if (feature.id === 'message_allowance') {
        thresholds.push({
          featureId: feature.id,
          featureName: feature.name,
          percentUsed,
          currentUsage,
          limit,
          alertLevel,
          upgradeAction: 'plan',
          upgradeCategory: 'plan',
          upgradeAddonId: '',
          upgradeAddonName: '',
          upgradePricePence: 0,
        });
        continue;
      }

      const upgradeInfo = FEATURE_TO_UPGRADE_MAP[feature.id] || {
        category: 'data_pack',
        addonId: 'data_pack_500',
        defaultName: 'Extra Knowledge (500 Knowledge Items)',
      };

      const catalogItem = catalogMap.get(upgradeInfo.addonId);
      const upgradePricePence = catalogItem?.monthly_price_pence ?? 0;
      const upgradeAddonName = catalogItem?.name || upgradeInfo.defaultName;

      thresholds.push({
        featureId: feature.id,
        featureName: feature.name,
        percentUsed,
        currentUsage,
        limit,
        alertLevel,
        upgradeAction: 'addon',
        upgradeCategory: upgradeInfo.category,
        upgradeAddonId: upgradeInfo.addonId,
        upgradeAddonName,
        upgradePricePence,
      });
    }
  }

  return thresholds;
}

// =========================================================================
// Metered Usage Logging
// =========================================================================
export async function logMeteredUsage(
  dbClient: any,
  tenantId: string,
  featureId: string,
  quantity: number = 1,
  description?: string,
  options?: { sectorTag?: string },
): Promise<boolean> {
  // Write to both usage_ledger (for entitlement checks) and usage_logs (for analytics).
  // supabase-js returns insert failures as { error } and does not throw.
  const recordedAt = new Date().toISOString();
  const ledgerResult = await dbClient.from('usage_ledger').insert({
    tenant_id: tenantId,
    feature_id: featureId,
    quantity,
    usage_type: 'consumption',
    sector_tag: options?.sectorTag || null,
    recorded_at: recordedAt,
  });
  if (ledgerResult?.error) {
    console.error('[logMeteredUsage] usage_ledger insert failed', {
      tenantId,
      featureId,
      code: ledgerResult.error.code,
      message: ledgerResult.error.message,
    });
  }

  const logsResult = await dbClient.from('usage_logs').insert({
    tenant_id: tenantId,
    feature_id: featureId,
    amount: quantity,
    description: description || null,
  });
  if (logsResult?.error) {
    console.error('[logMeteredUsage] usage_logs insert failed', {
      tenantId,
      featureId,
      code: logsResult.error.code,
      message: logsResult.error.message,
    });
  }
  return !ledgerResult?.error && !logsResult?.error;
}

// =========================================================================
// Allocate Rolling Credits (called on subscription renewal)
// =========================================================================
export async function allocateRollingCredits(
  tenantId: string,
  featureId: string,
  quantity: number,
  addonCatalogId?: string,
  options?: { sectorTag?: string; billingPeriodStart?: string },
): Promise<{ id?: string } | void> {
  const supabase = createAdminClient();
  const now = new Date();
  const expiresAt = resolveAllocationExpiresAt({
    sectorTag: options?.sectorTag,
    billingPeriodStart: options?.billingPeriodStart,
    now,
  });

  const { data, error } = await supabase.from('usage_ledger').insert({
    tenant_id: tenantId,
    feature_id: featureId,
    quantity,
    usage_type: 'allocation',
    billing_period_start: options?.billingPeriodStart || now.toISOString(),
    expires_at: expiresAt,
    addon_catalog_id: addonCatalogId || null,
    sector_tag: options?.sectorTag || null,
    recorded_at: now.toISOString(),
  }).select('id').maybeSingle();

  if (error) {
    const wrapped = new Error(error.message || 'Failed to allocate rolling credits') as Error & { code?: string };
    wrapped.code = error.code;
    throw wrapped;
  }
  return data || undefined;
}
