import { listSlidingTiers, type SlidingCatalogShape } from '@/lib/billing/sliding-addon-tiers';
import {
  chargeAutoTopupOffSession,
  type AutoTopupChargeResult,
} from '@/lib/billing/auto-topup-stripe';
import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import {
  BATCH2_AUTO_TOPUP_LIMIT,
  BATCH2_AUTO_TOPUP_PAYMENT,
  BATCH2_AUTO_TOPUP_RECEIPT,
} from '@/lib/email/system/templates/batch-2';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';
import { loadTenantVoiceGateAllowance } from '@/lib/entitlements';
import { londonBillingMonth } from '@/lib/sms/sms-runout';

export const VOICE_AUTO_TOPUP_MAX_PACKS_PER_MONTH = 3;
export const VOICE_PACK_CATALOG_ID = 'voice_pack_20';
const STALE_PENDING_MS = 15 * 60 * 1000;
export const VOICE_AUTO_TOPUP_GATE_TIMEOUT_MS = 5000;

export type VoiceAutoTopupLedgerClient = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
  rpc?: (
    fn: string,
    args: Record<string, unknown>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<{ data: any; error: { message?: string; code?: string } | null }>;
};

export type VoiceAutoTopupCatalog = SlidingCatalogShape & { id?: string };

export function voiceAutoTopupHardCeilingPence(catalog: VoiceAutoTopupCatalog): number {
  const maxPrice = catalog.max_price_pence ?? catalog.monthly_price_pence ?? 0;
  return maxPrice * VOICE_AUTO_TOPUP_MAX_PACKS_PER_MONTH;
}

export function clampVoiceAutoTopupCap(input: {
  requestedCapPence: number | null;
  packPricePence: number;
  catalogueMaxPricePence: number;
}): number {
  const hard = input.catalogueMaxPricePence * VOICE_AUTO_TOPUP_MAX_PACKS_PER_MONTH;
  const minimum = input.packPricePence;
  const requested = input.requestedCapPence == null ? minimum : input.requestedCapPence;
  return Math.min(hard, Math.max(minimum, requested));
}

export function voiceAutoTopupCrossingKey(tenantId: string, consumed: number, now = new Date()): string {
  return `${londonBillingMonth(now)}:${tenantId}:${Math.max(0, Math.floor(consumed))}`;
}

export function voicePackTier(catalog: VoiceAutoTopupCatalog, packMinutes: number) {
  return listSlidingTiers(catalog).find((tier) => tier.voiceMinutes === packMinutes) ?? null;
}

export function voiceAutoTopupPatchFromBody(
  body: Record<string, unknown>,
  catalog: VoiceAutoTopupCatalog | null,
): { ok: true; patch: Record<string, unknown> | null } | { ok: false; error: string } {
  const touched = [
    'voice_auto_topup',
    'voiceAutoTopup',
    'voice_auto_topup_threshold',
    'voiceAutoTopupThreshold',
    'voice_auto_topup_amount',
    'voiceAutoTopupAmount',
    'voice_auto_topup_monthly_cap_pence',
    'voiceAutoTopupMonthlyCapPence',
  ].some((key) => body[key] !== undefined);
  if (!touched) return { ok: true, patch: null };

  const enabledRaw = body.voice_auto_topup ?? body.voiceAutoTopup;
  const enabled = enabledRaw === undefined ? undefined : Boolean(enabledRaw);
  if (enabled === false) {
    return { ok: true, patch: { voice_auto_topup: false } };
  }

  const packRaw = body.voice_auto_topup_amount ?? body.voiceAutoTopupAmount;
  const thresholdRaw = body.voice_auto_topup_threshold ?? body.voiceAutoTopupThreshold;
  const capRaw = body.voice_auto_topup_monthly_cap_pence ?? body.voiceAutoTopupMonthlyCapPence;
  const packMinutes = Number(packRaw);
  const threshold = Number(thresholdRaw);
  if (!catalog || !voicePackTier(catalog, packMinutes)) {
    return { ok: false, error: 'Choose a voice pack size from the catalogue before turning on auto top-up.' };
  }
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 130) {
    return { ok: false, error: 'Choose how many minutes are left before an automatic top-up.' };
  }
  const tier = voicePackTier(catalog, packMinutes)!;
  const requestedCap = capRaw === undefined || capRaw === null || capRaw === '' ? null : Number(capRaw);
  if (requestedCap !== null && (!Number.isInteger(requestedCap) || requestedCap < 1)) {
    return { ok: false, error: 'The monthly spending cap must be a whole number of pence.' };
  }
  const cap = clampVoiceAutoTopupCap({
    requestedCapPence: requestedCap,
    packPricePence: tier.pricePence,
    catalogueMaxPricePence: catalog.max_price_pence ?? tier.pricePence,
  });
  return {
    ok: true,
    patch: {
      voice_auto_topup: true,
      voice_auto_topup_threshold: threshold,
      voice_auto_topup_amount: packMinutes,
      voice_auto_topup_monthly_cap_pence: cap,
    },
  };
}

type Charger = (input: Parameters<typeof chargeAutoTopupOffSession>[0]) => Promise<AutoTopupChargeResult>;

let testCharger: Charger | null = null;

export function setVoiceAutoTopupChargerForTests(charger: Charger | null): void {
  if ((process.env.PLAYWRIGHT_TEST || '').trim() !== 'true') return;
  testCharger = charger;
}

function nextLondonMonthStart(now = new Date()): string {
  const [yearText, monthText] = londonBillingMonth(now).split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  if (month === 12) return `${year + 1}-01-01`;
  return `${year}-${String(month + 1).padStart(2, '0')}-01`;
}

function londonDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value || '1970';
  const month = parts.find((part) => part.type === 'month')?.value || '01';
  const day = parts.find((part) => part.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

async function sendTopupEmail(input: {
  tenantId: string;
  templateKey: string;
  idempotencyKey: string;
  data: Record<string, string>;
}): Promise<void> {
  const account = await loadAccountEmailContext(input.tenantId);
  if (!account.ok) return;
  await sendSystemEmail({
    templateKey: input.templateKey,
    tenantId: input.tenantId,
    to: account.account.email,
    idempotencyKey: input.idempotencyKey,
    data: {
      ...input.data,
      businessName: account.account.businessName,
      billingUrl: account.account.billingUrl,
    },
  });
}

function voiceMinutesRemaining(snapshot: {
  allowanceMinutes: number | null;
  balance: { consumed: number };
}): number | null {
  if (snapshot.allowanceMinutes === null) return null;
  return Math.max(0, snapshot.allowanceMinutes - snapshot.balance.consumed);
}

export type VoiceAutoTopupRunResult = {
  bought: boolean;
  reason:
    | 'off'
    | 'above_threshold'
    | 'bought'
    | 'already_started'
    | 'capped'
    | 'payment_failed'
    | 'no_saved_card'
    | 'needs_confirmation'
    | 'unreadable'
    | 'timeout';
};

export async function runVoiceAutoTopupIfNeeded(
  tenantId: string,
  supabase: VoiceAutoTopupLedgerClient,
  now = new Date(),
): Promise<VoiceAutoTopupRunResult> {
  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select(
      'id, voice_auto_topup, voice_auto_topup_threshold, voice_auto_topup_amount, voice_auto_topup_monthly_cap_pence, stripe_customer_id',
    )
    .eq('id', tenantId)
    .maybeSingle();
  if (tenantError || !tenant?.voice_auto_topup) {
    return { bought: false, reason: tenantError ? 'unreadable' : 'off' };
  }

  const allowance = await loadTenantVoiceGateAllowance(tenantId, supabase);
  if (!allowance.ok) return { bought: false, reason: 'unreadable' };
  const remaining = voiceMinutesRemaining(allowance.snapshot);
  if (remaining === null) return { bought: false, reason: 'above_threshold' };
  const threshold = Number(tenant.voice_auto_topup_threshold || 0);
  if (remaining > threshold) {
    return { bought: false, reason: 'above_threshold' };
  }

  const { data: catalog } = await supabase
    .from('addon_catalog')
    .select('id, monthly_price_pence, max_price_pence, price_step_pence, included_voice_minutes, max_voice_minutes')
    .eq('id', VOICE_PACK_CATALOG_ID)
    .maybeSingle();
  const tier = catalog ? voicePackTier(catalog, Number(tenant.voice_auto_topup_amount)) : null;
  if (!tier) {
    await turnOff(supabase, tenantId);
    return { bought: false, reason: 'payment_failed' };
  }

  const month = londonBillingMonth(now);
  const crossingKey = voiceAutoTopupCrossingKey(tenantId, allowance.snapshot.balance.consumed, now);
  const cap = clampVoiceAutoTopupCap({
    requestedCapPence: tenant.voice_auto_topup_monthly_cap_pence == null
      ? tier.pricePence
      : Number(tenant.voice_auto_topup_monthly_cap_pence),
    packPricePence: tier.pricePence,
    catalogueMaxPricePence: catalog.max_price_pence ?? tier.pricePence,
  });
  const { data: grantedRows } = await supabase
    .from('voice_auto_topup_events')
    .select('price_pence')
    .eq('tenant_id', tenantId)
    .eq('billing_month', month)
    .eq('status', 'granted');
  const spent = (grantedRows || []).reduce((sum: number, row: { price_pence?: number }) => sum + Number(row.price_pence || 0), 0);
  if (spent + tier.pricePence > cap) {
    await sendTopupEmail({
      tenantId,
      templateKey: BATCH2_AUTO_TOPUP_LIMIT,
      idempotencyKey: `voice:auto-topup-limit:${tenantId}:${month}`,
      data: {
        limitDescription: `£${(cap / 100).toFixed(2)} of automatic voice packs this month`,
        nextBillingDate: nextLondonMonthStart(now),
      },
    });
    return { bought: false, reason: 'capped' };
  }

  const staleBefore = new Date(now.getTime() - STALE_PENDING_MS).toISOString();
  await supabase
    .from('voice_auto_topup_events')
    .update({ status: 'failed' })
    .eq('tenant_id', tenantId)
    .eq('crossing_key', crossingKey)
    .eq('status', 'pending')
    .lt('created_at', staleBefore);

  const { error: insertError } = await supabase.from('voice_auto_topup_events').insert({
    tenant_id: tenantId,
    crossing_key: crossingKey,
    billing_month: month,
    status: 'pending',
    pack_minutes: tier.voiceMinutes,
    price_pence: tier.pricePence,
  });
  if (insertError) {
    return { bought: false, reason: 'already_started' };
  }

  const customerId = typeof tenant.stripe_customer_id === 'string' ? tenant.stripe_customer_id.trim() : '';
  const charger = testCharger || chargeAutoTopupOffSession;
  const charge = customerId
    ? await charger({
      amountPence: tier.pricePence,
      customerId,
      description: `One-off pack of ${tier.voiceMinutes} voice minutes. Expires 3 months after purchase.`,
      idempotencyKey: `voice-auto-topup:${tenantId}:${crossingKey}`,
      metadata: {
        tenant_id: tenantId,
        addon_catalog_id: VOICE_PACK_CATALOG_ID,
        category: 'voice_pack',
        is_one_off: 'true',
        is_addon: 'true',
        auto_topup: 'true',
        custom_voice_minutes: String(tier.voiceMinutes),
        custom_price_pence: String(tier.pricePence),
      },
    })
    : { ok: false as const, reason: 'no_saved_card' as const, message: 'No saved card on the account.' };

  if (!charge.ok) {
    await supabase
      .from('voice_auto_topup_events')
      .update({ status: 'failed' })
      .eq('tenant_id', tenantId)
      .eq('crossing_key', crossingKey)
      .eq('status', 'pending');
    await turnOff(supabase, tenantId);
    await sendTopupEmail({
      tenantId,
      templateKey: BATCH2_AUTO_TOPUP_PAYMENT,
      idempotencyKey: `voice:auto-topup-payment:${tenantId}:${crossingKey}`,
      data: {
        paymentState: charge.reason === 'needs_confirmation' ? 'needs_confirmation' : 'failed',
        packName: `${tier.voiceMinutes} voice minutes`,
        amountPence: String(tier.pricePence),
      },
    });
    return { bought: false, reason: charge.reason };
  }

  const grant = supabase.rpc
    ? await supabase.rpc('grant_one_off_pack', {
      p_tenant_id: tenantId,
      p_addon_catalog_id: VOICE_PACK_CATALOG_ID,
      p_stripe_session_id: charge.paymentIntentId,
      p_audit_new_value: {
        source: 'voice_auto_topup',
        voice_minutes: tier.voiceMinutes,
        price_pence: tier.pricePence,
        stripe_session_id: charge.paymentIntentId,
      },
      p_audit_summary: `Automatic one-off pack of ${tier.voiceMinutes} voice minutes.`,
      p_credits: [{ feature_id: 'voice_minutes', quantity: tier.voiceMinutes }],
    })
    : { data: null, error: { message: 'grant rpc missing' } };

  if (grant.error) {
    await supabase
      .from('voice_auto_topup_events')
      .update({ status: 'failed', stripe_payment_intent_id: charge.paymentIntentId })
      .eq('tenant_id', tenantId)
      .eq('crossing_key', crossingKey)
      .eq('status', 'pending');
    await turnOff(supabase, tenantId);
    return { bought: false, reason: 'payment_failed' };
  }

  await supabase
    .from('voice_auto_topup_events')
    .update({ status: 'granted', stripe_payment_intent_id: charge.paymentIntentId })
    .eq('tenant_id', tenantId)
    .eq('crossing_key', crossingKey)
    .eq('status', 'pending');

  await sendTopupEmail({
    tenantId,
    templateKey: BATCH2_AUTO_TOPUP_RECEIPT,
    idempotencyKey: `batch2:auto-topup-receipt:${tenantId}:${charge.paymentIntentId}`,
    data: {
      purchasedOn: londonDate(now),
      packName: `${tier.voiceMinutes} voice minutes`,
      amountPence: String(tier.pricePence),
    },
  });
  return { bought: true, reason: 'bought' };
}

export async function runVoiceAutoTopupWithinMs(
  tenantId: string,
  supabase: VoiceAutoTopupLedgerClient,
  timeoutMs: number,
  now = new Date(),
): Promise<VoiceAutoTopupRunResult> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      runVoiceAutoTopupIfNeeded(tenantId, supabase, now),
      new Promise<VoiceAutoTopupRunResult>((resolve) => {
        timer = setTimeout(() => resolve({ bought: false, reason: 'timeout' }), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function turnOff(supabase: VoiceAutoTopupLedgerClient, tenantId: string): Promise<void> {
  await supabase.from('tenants').update({ voice_auto_topup: false }).eq('id', tenantId);
}