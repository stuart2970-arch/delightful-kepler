import {
  createAdminClient,
  getTenantEffectiveLimit,
  logMeteredUsage,
  resolveSmsAllowance,
} from '@/lib/entitlements';
import {
  isMonthlyAllowanceSectorTag,
  isPurchasedPackSectorTag,
} from '@/lib/billing/credit-allocation-policy';
import { usageAlertLevel, type UsageAlertLevel } from '@/lib/usage-alerts';

export const WHATSAPP_USAGE_FEATURE_ID = 'whatsapp_messages';

export type WhatsAppAllowanceBalance = {
  allocated: number;
  consumed: number;
  remaining: number;
  packAllocated: number;
  monthlyAllocated: number;
};

type LedgerClient = { from: (table: string) => any };

function monthStartIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export async function loadTenantWhatsAppAllowance(
  tenantId: string,
  supabase: LedgerClient = createAdminClient(),
  now = new Date(),
): Promise<{ ok: true; balance: WhatsAppAllowanceBalance } | { ok: false; error: string }> {
  const threeMonthsAgo = new Date(now);
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

  const [allocationRead, consumptionRead, catalogLimit] = await Promise.all([
    supabase
      .from('usage_ledger')
      .select('quantity, sector_tag, expires_at, billing_period_start')
      .eq('tenant_id', tenantId)
      .eq('feature_id', WHATSAPP_USAGE_FEATURE_ID)
      .eq('usage_type', 'allocation'),
    supabase
      .from('usage_ledger')
      .select('quantity')
      .eq('tenant_id', tenantId)
      .eq('feature_id', WHATSAPP_USAGE_FEATURE_ID)
      .eq('usage_type', 'consumption')
      .gte('recorded_at', monthStartIso(now)),
    getTenantEffectiveLimit(tenantId, WHATSAPP_USAGE_FEATURE_ID),
  ]);

  if (allocationRead?.error || consumptionRead?.error) {
    return {
      ok: false,
      error: allocationRead?.error?.message || consumptionRead?.error?.message || 'usage_ledger read failed',
    };
  }

  let packAllocated = 0;
  let monthlyAllocated = 0;
  for (const row of allocationRead?.data ?? []) {
    const quantity = Number(row.quantity || 0);
    if (isPurchasedPackSectorTag(row.sector_tag)) {
      const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : 0;
      const periodStart = row.billing_period_start ? new Date(row.billing_period_start).getTime() : 0;
      if (expiresAt >= now.getTime() && periodStart >= threeMonthsAgo.getTime()) {
        packAllocated += quantity;
      }
      continue;
    }
    if (isMonthlyAllowanceSectorTag(row.sector_tag) || !row.sector_tag) {
      const expiresAt = row.expires_at ? new Date(row.expires_at).getTime() : Number.POSITIVE_INFINITY;
      if (expiresAt >= now.getTime()) monthlyAllocated += quantity;
    }
  }

  const consumed = (consumptionRead?.data ?? []).reduce(
    (sum: number, row: { quantity?: number | null }) => sum + Number(row.quantity || 0),
    0,
  );

  const resolved = resolveSmsAllowance({
    packAllocated,
    packConsumed: consumed,
    monthlyAllowanceInLedger: monthlyAllocated,
    addonCatalogLimit: catalogLimit == null ? 0 : Number(catalogLimit),
    currentPeriodConsumed: consumed,
  });

  return {
    ok: true,
    balance: {
      ...resolved,
      packAllocated,
      monthlyAllocated: monthlyAllocated > 0 ? monthlyAllocated : catalogLimit == null ? 0 : Number(catalogLimit),
    },
  };
}

export async function checkWhatsAppAllowance(
  tenantId: string,
  supabase: LedgerClient = createAdminClient(),
): Promise<{
  allowed: boolean;
  balance: WhatsAppAllowanceBalance | null;
  reason: 'under_allowance' | 'no_messages_left' | 'no_allowance' | 'unreadable';
}> {
  const snapshot = await loadTenantWhatsAppAllowance(tenantId, supabase);
  if (!snapshot.ok) {
    return { allowed: false, balance: null, reason: 'unreadable' };
  }
  if (snapshot.balance.allocated <= 0) {
    return { allowed: false, balance: snapshot.balance, reason: 'no_allowance' };
  }
  if (snapshot.balance.remaining < 1) {
    return { allowed: false, balance: snapshot.balance, reason: 'no_messages_left' };
  }
  return { allowed: true, balance: snapshot.balance, reason: 'under_allowance' };
}

export function whatsappCapacityAlert(balance: WhatsAppAllowanceBalance): {
  percentUsed: number;
  alertLevel: UsageAlertLevel;
} | null {
  if (balance.allocated <= 0) return null;
  const percentUsed = Math.round((balance.consumed / balance.allocated) * 100);
  const alertLevel = usageAlertLevel(percentUsed);
  if (alertLevel === 'none') return null;
  return { percentUsed, alertLevel };
}

export async function recordOutboundWhatsAppAiUsage(
  supabase: LedgerClient,
  tenantId: string,
): Promise<boolean> {
  const logged = await logMeteredUsage(
    supabase,
    tenantId,
    WHATSAPP_USAGE_FEATURE_ID,
    1,
    'Outbound WhatsApp AI reply',
    { sectorTag: 'whatsapp_outbound' },
  );
  if (logged) {
    try {
      const { observeWhatsAppBalanceAfterUse } = await import('./whatsapp-runout');
      await observeWhatsAppBalanceAfterUse(tenantId, supabase);
    } catch (error: unknown) {
      console.error('[whatsapp] usage notice failed', error);
    }
  }
  return logged;
}
