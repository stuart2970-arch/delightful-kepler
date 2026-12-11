import Stripe from 'stripe';
import { listSlidingTiers, type SlidingCatalogShape } from '@/lib/billing/sliding-addon-tiers';
import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import {
  BATCH2_AUTO_TOPUP_LIMIT,
  BATCH2_AUTO_TOPUP_PAYMENT,
  BATCH2_AUTO_TOPUP_RECEIPT,
} from '@/lib/email/system/templates/batch-2';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';
import { isProductionAppUrl } from '@/lib/env/dev-safety';
import { loadTenantSmsAllowance } from '@/lib/sms/sms-allowance';
import { londonBillingMonth } from '@/lib/sms/sms-runout';

/**
 * Monthly spending cap.
 * The tenant chooses 1, 2, or 3 packs. The minimum is the price of the chosen
 * pack, otherwise a buy can never happen. The hard ceiling is three times the
 * catalogue's highest pack price (currently £14.99 × 3 = £44.97), so a high
 * cap or a bug cannot buy an unbounded number of packs in one London month.
 * The default, when they do not raise it, is one pack: one automatic purchase
 * that month. A later buy in the same month happens only after those texts are
 * used back below the threshold and the month's spend is still inside the cap.
 *
 * Separately, at most one top-up starts per threshold crossing. The crossing
 * key is the London month plus the texts already used. After a grant, remaining
 * texts rise above the threshold. A second caller for the same crossing hits
 * the unique index. A failed charge does not hold the crossing, and it turns
 * auto top-up off.
 */
export const SMS_AUTO_TOPUP_MAX_PACKS_PER_MONTH = 3;
export const SMS_PACK_CATALOG_ID = 'sms_pack_100';
/** Off until launch. Staging, Playwright, CI, and local runs never honour it. */
export const SMS_AUTO_TOPUP_LIVE_CHARGES = 'SMS_AUTO_TOPUP_LIVE_CHARGES';
const STALE_PENDING_MS = 15 * 60 * 1000;

type LedgerClient = {
  from: (table: string) => any;
  rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: any; error: { message?: string; code?: string } | null }>;
};

export type SmsAutoTopupCatalog = SlidingCatalogShape & { id?: string };

export function smsAutoTopupHardCeilingPence(catalog: SmsAutoTopupCatalog): number {
  const maxPrice = catalog.max_price_pence ?? catalog.monthly_price_pence ?? 0;
  return maxPrice * SMS_AUTO_TOPUP_MAX_PACKS_PER_MONTH;
}

export function clampSmsAutoTopupCap(input: {
  requestedCapPence: number | null;
  packPricePence: number;
  catalogueMaxPricePence: number;
}): number {
  const hard = input.catalogueMaxPricePence * SMS_AUTO_TOPUP_MAX_PACKS_PER_MONTH;
  const minimum = input.packPricePence;
  const requested = input.requestedCapPence == null ? minimum : input.requestedCapPence;
  return Math.min(hard, Math.max(minimum, requested));
}

export function smsAutoTopupCrossingKey(tenantId: string, consumed: number, now = new Date()): string {
  return `${londonBillingMonth(now)}:${tenantId}:${Math.max(0, Math.floor(consumed))}`;
}

export function smsPackTier(catalog: SmsAutoTopupCatalog, packSms: number) {
  return listSlidingTiers(catalog).find((tier) => tier.sms === packSms) ?? null;
}

export function smsAutoTopupPatchFromBody(
  body: Record<string, unknown>,
  catalog: SmsAutoTopupCatalog | null,
): { ok: true; patch: Record<string, unknown> | null } | { ok: false; error: string } {
  const touched = [
    'sms_auto_topup',
    'smsAutoTopup',
    'sms_auto_topup_threshold',
    'smsAutoTopupThreshold',
    'sms_auto_topup_pack_sms',
    'smsAutoTopupPackSms',
    'sms_auto_topup_monthly_cap_pence',
    'smsAutoTopupMonthlyCapPence',
  ].some((key) => body[key] !== undefined);
  if (!touched) return { ok: true, patch: null };

  const enabledRaw = body.sms_auto_topup ?? body.smsAutoTopup;
  const enabled = enabledRaw === undefined ? undefined : Boolean(enabledRaw);
  if (enabled === false) {
    return { ok: true, patch: { sms_auto_topup: false } };
  }

  const packRaw = body.sms_auto_topup_pack_sms ?? body.smsAutoTopupPackSms;
  const thresholdRaw = body.sms_auto_topup_threshold ?? body.smsAutoTopupThreshold;
  const capRaw = body.sms_auto_topup_monthly_cap_pence ?? body.smsAutoTopupMonthlyCapPence;
  const packSms = Number(packRaw);
  const threshold = Number(thresholdRaw);
  if (!catalog || !smsPackTier(catalog, packSms)) {
    return { ok: false, error: 'Choose a text pack size from the catalogue before turning on auto top-up.' };
  }
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 550) {
    return { ok: false, error: 'Choose how many texts are left before an automatic top-up.' };
  }
  const tier = smsPackTier(catalog, packSms)!;
  const requestedCap = capRaw === undefined || capRaw === null || capRaw === '' ? null : Number(capRaw);
  if (requestedCap !== null && (!Number.isInteger(requestedCap) || requestedCap < 1)) {
    return { ok: false, error: 'The monthly spending cap must be a whole number of pence.' };
  }
  const cap = clampSmsAutoTopupCap({
    requestedCapPence: requestedCap,
    packPricePence: tier.pricePence,
    catalogueMaxPricePence: catalog.max_price_pence ?? tier.pricePence,
  });
  return {
    ok: true,
    patch: {
      sms_auto_topup: true,
      sms_auto_topup_threshold: threshold,
      sms_auto_topup_pack_sms: packSms,
      sms_auto_topup_monthly_cap_pence: cap,
    },
  };
}

type ChargeInput = {
  amountPence: number;
  customerId: string;
  description: string;
  metadata: Record<string, string>;
  idempotencyKey: string;
};

type ChargeResult =
  | { ok: true; paymentIntentId: string }
  | { ok: false; reason: 'no_saved_card' | 'payment_failed' | 'needs_confirmation'; message: string };

type Charger = (input: ChargeInput) => Promise<ChargeResult>;

let testCharger: Charger | null = null;

export function setSmsAutoTopupChargerForTests(charger: Charger | null): void {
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

export function smsAutoTopupLiveChargesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env[SMS_AUTO_TOPUP_LIVE_CHARGES] || '').trim() !== 'true') return false;
  if ((env.PLAYWRIGHT_TEST || '').trim() === 'true') return false;
  if ((env.CI || '').trim() === 'true') return false;
  if ((env.NODE_ENV || '').trim().toLowerCase() !== 'production') return false;
  const appEnv = (env.APP_ENV || env.NEXT_PUBLIC_ENV || '').trim().toLowerCase();
  if (appEnv === 'development' || appEnv === 'test') return false;
  return isProductionAppUrl(env.NEXT_PUBLIC_APP_URL) || isProductionAppUrl(env.APP_URL);
}

export function smsAutoTopupAcceptsStripeKey(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): 'mock' | 'test' | 'live' | 'refuse' {
  const trimmed = key.trim();
  const playwright = (env.PLAYWRIGHT_TEST || '').trim() === 'true';
  if (playwright && (trimmed === '' || trimmed === 'sk_test_mock')) return 'mock';
  if (trimmed.startsWith('sk_test_') || trimmed.startsWith('rk_test_')) return 'test';
  if (
    (trimmed.startsWith('sk_live_') || trimmed.startsWith('rk_live_')) &&
    smsAutoTopupLiveChargesEnabled(env)
  ) {
    return 'live';
  }
  return 'refuse';
}

async function defaultCharge(input: ChargeInput): Promise<ChargeResult> {
  const key = (process.env.STRIPE_SECRET_KEY || '').trim();
  const accepted = smsAutoTopupAcceptsStripeKey(key);
  if (accepted === 'mock') {
    return { ok: false, reason: 'no_saved_card', message: 'No saved card on the account.' };
  }
  if (accepted !== 'test' && accepted !== 'live') {
    const liveKey = key.startsWith('sk_live_') || key.startsWith('rk_live_');
    return {
      ok: false,
      reason: 'payment_failed',
      message: liveKey
        ? 'Automatic text top-up is not charging live cards.'
        : 'The automatic top-up payment did not go through.',
    };
  }
  const stripe = new Stripe(key, { apiVersion: '2023-10-16' as Stripe.LatestApiVersion });
  const customer = await stripe.customers.retrieve(input.customerId);
  if (customer.deleted) {
    return { ok: false, reason: 'no_saved_card', message: 'No saved card on the account.' };
  }
  const defaultMethod = customer.invoice_settings?.default_payment_method;
  let paymentMethodId = typeof defaultMethod === 'string' ? defaultMethod : defaultMethod?.id;
  if (!paymentMethodId) {
    const methods = await stripe.paymentMethods.list({ customer: input.customerId, type: 'card', limit: 1 });
    paymentMethodId = methods.data[0]?.id;
  }
  if (!paymentMethodId) {
    return { ok: false, reason: 'no_saved_card', message: 'No saved card on the account.' };
  }
  try {
    const intent = await stripe.paymentIntents.create({
      amount: input.amountPence,
      currency: 'gbp',
      customer: input.customerId,
      payment_method: paymentMethodId,
      off_session: true,
      confirm: true,
      description: input.description,
      metadata: input.metadata,
    }, { idempotencyKey: input.idempotencyKey });
    if (intent.status === 'succeeded' && intent.id) {
      return { ok: true, paymentIntentId: intent.id };
    }
    if (intent.status === 'requires_action' || intent.status === 'requires_confirmation') {
      return { ok: false, reason: 'needs_confirmation', message: 'The bank needs confirmation before this top-up.' };
    }
    return { ok: false, reason: 'payment_failed', message: 'The automatic top-up payment did not go through.' };
  } catch (error: unknown) {
    const code = typeof error === 'object' && error && 'code' in error ? String((error as { code?: string }).code) : '';
    if (code === 'authentication_required') {
      return { ok: false, reason: 'needs_confirmation', message: 'The bank needs confirmation before this top-up.' };
    }
    return { ok: false, reason: 'payment_failed', message: 'The automatic top-up payment did not go through.' };
  }
}

export type SmsAutoTopupRunResult = {
  bought: boolean;
  reason: 'off' | 'above_threshold' | 'bought' | 'already_started' | 'capped' | 'payment_failed' | 'no_saved_card' | 'needs_confirmation' | 'unreadable';
};

export async function runSmsAutoTopupIfNeeded(
  tenantId: string,
  supabase: LedgerClient,
  now = new Date(),
): Promise<SmsAutoTopupRunResult> {
  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select('id, sms_auto_topup, sms_auto_topup_threshold, sms_auto_topup_pack_sms, sms_auto_topup_monthly_cap_pence, stripe_customer_id')
    .eq('id', tenantId)
    .maybeSingle();
  if (tenantError || !tenant?.sms_auto_topup) {
    return { bought: false, reason: tenantError ? 'unreadable' : 'off' };
  }

  const snapshot = await loadTenantSmsAllowance(tenantId, supabase as any);
  if (!snapshot.ok) return { bought: false, reason: 'unreadable' };
  const threshold = Number(tenant.sms_auto_topup_threshold || 0);
  if (snapshot.balance.remaining >= threshold) {
    return { bought: false, reason: 'above_threshold' };
  }

  const { data: catalog } = await supabase
    .from('addon_catalog')
    .select('id, monthly_price_pence, max_price_pence, price_step_pence, included_sms, max_sms')
    .eq('id', SMS_PACK_CATALOG_ID)
    .maybeSingle();
  const tier = catalog ? smsPackTier(catalog, Number(tenant.sms_auto_topup_pack_sms)) : null;
  if (!tier) {
    await turnOff(supabase, tenantId);
    return { bought: false, reason: 'payment_failed' };
  }

  const month = londonBillingMonth(now);
  const crossingKey = smsAutoTopupCrossingKey(tenantId, snapshot.balance.consumed, now);
  const cap = clampSmsAutoTopupCap({
    requestedCapPence: tenant.sms_auto_topup_monthly_cap_pence == null
      ? tier.pricePence
      : Number(tenant.sms_auto_topup_monthly_cap_pence),
    packPricePence: tier.pricePence,
    catalogueMaxPricePence: catalog.max_price_pence ?? tier.pricePence,
  });
  const { data: grantedRows } = await supabase
    .from('sms_auto_topup_events')
    .select('price_pence')
    .eq('tenant_id', tenantId)
    .eq('billing_month', month)
    .eq('status', 'granted');
  const spent = (grantedRows || []).reduce((sum: number, row: { price_pence?: number }) => sum + Number(row.price_pence || 0), 0);
  if (spent + tier.pricePence > cap) {
    await sendTopupEmail({
      tenantId,
      templateKey: BATCH2_AUTO_TOPUP_LIMIT,
      idempotencyKey: `sms:auto-topup-limit:${tenantId}:${month}`,
      data: {
        limitDescription: `£${(cap / 100).toFixed(2)} of automatic text packs this month`,
        nextBillingDate: nextLondonMonthStart(now),
      },
    });
    return { bought: false, reason: 'capped' };
  }

  const staleBefore = new Date(now.getTime() - STALE_PENDING_MS).toISOString();
  await supabase
    .from('sms_auto_topup_events')
    .update({ status: 'failed' })
    .eq('tenant_id', tenantId)
    .eq('crossing_key', crossingKey)
    .eq('status', 'pending')
    .lt('created_at', staleBefore);

  const { error: insertError } = await supabase.from('sms_auto_topup_events').insert({
    tenant_id: tenantId,
    crossing_key: crossingKey,
    billing_month: month,
    status: 'pending',
    pack_sms: tier.sms,
    price_pence: tier.pricePence,
  });
  if (insertError) {
    return { bought: false, reason: 'already_started' };
  }

  const customerId = typeof tenant.stripe_customer_id === 'string' ? tenant.stripe_customer_id.trim() : '';
  const charger = testCharger || defaultCharge;
  const charge = customerId
    ? await charger({
      amountPence: tier.pricePence,
      customerId,
      description: `One-off pack of ${tier.sms} texts. Expires 3 months after purchase.`,
      idempotencyKey: `sms-auto-topup:${tenantId}:${crossingKey}`,
      metadata: {
        tenant_id: tenantId,
        addon_catalog_id: SMS_PACK_CATALOG_ID,
        category: 'sms_pack',
        is_one_off: 'true',
        is_addon: 'true',
        auto_topup: 'true',
        custom_sms: String(tier.sms),
        custom_price_pence: String(tier.pricePence),
      },
    })
    : { ok: false as const, reason: 'no_saved_card' as const, message: 'No saved card on the account.' };

  if (!charge.ok) {
    await supabase
      .from('sms_auto_topup_events')
      .update({ status: 'failed' })
      .eq('tenant_id', tenantId)
      .eq('crossing_key', crossingKey)
      .eq('status', 'pending');
    await turnOff(supabase, tenantId);
    await sendTopupEmail({
      tenantId,
      templateKey: BATCH2_AUTO_TOPUP_PAYMENT,
      idempotencyKey: `sms:auto-topup-payment:${tenantId}:${crossingKey}`,
      data: {
        paymentState: charge.reason === 'needs_confirmation' ? 'needs_confirmation' : 'failed',
        packName: `${tier.sms} texts`,
        amountPence: String(tier.pricePence),
      },
    });
    return { bought: false, reason: charge.reason };
  }

  const grant = supabase.rpc
    ? await supabase.rpc('grant_one_off_pack', {
      p_tenant_id: tenantId,
      p_addon_catalog_id: SMS_PACK_CATALOG_ID,
      p_stripe_session_id: charge.paymentIntentId,
      p_audit_new_value: {
        source: 'sms_auto_topup',
        sms: tier.sms,
        price_pence: tier.pricePence,
        stripe_session_id: charge.paymentIntentId,
      },
      p_audit_summary: `Automatic one-off pack of ${tier.sms} texts.`,
      p_credits: [{ feature_id: 'sms_messages', quantity: tier.sms }],
    })
    : { data: null, error: { message: 'grant rpc missing' } };

  if (grant.error) {
    await supabase
      .from('sms_auto_topup_events')
      .update({ status: 'failed', stripe_payment_intent_id: charge.paymentIntentId })
      .eq('tenant_id', tenantId)
      .eq('crossing_key', crossingKey)
      .eq('status', 'pending');
    await turnOff(supabase, tenantId);
    return { bought: false, reason: 'payment_failed' };
  }

  await supabase
    .from('sms_auto_topup_events')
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
      packName: `${tier.sms} texts`,
      amountPence: String(tier.pricePence),
    },
  });
  return { bought: true, reason: 'bought' };
}

async function turnOff(supabase: LedgerClient, tenantId: string): Promise<void> {
  await supabase.from('tenants').update({ sms_auto_topup: false }).eq('id', tenantId);
}
