import { allocateRollingCredits as allocateRollingCreditsDefault } from '@/lib/entitlements';
import {
  foundationCatalogTierIds,
  foundationVoiceMinutesCap,
  resolveEntitlementCatalogTierId,
} from '@/lib/billing/plan-tier-catalog';
import {
  claimStripeWebhookEvent,
  completeStripeWebhookEvent,
} from '@/lib/billing/stripe-webhook-event-idempotency';
import {
  invoiceAddonGrantSectorTag,
  oneOffGrantSectorTag,
  planVoiceCheckoutSectorTag,
} from '@/lib/billing/credit-grant-keys';
import { autoTopupTenantPatch, isBoltOnMetadata, mapAddonCategoryToFeatureId } from '@/lib/billing/bolt-on';
import { isRepeatableAddonCatalogId } from '@/lib/billing/repeatable-addons';
import { resolvePricePaidPence } from '@/lib/billing/account-ownership';
import {
  addonActivateStatusFields,
  addonDeactivateStatusFields,
  addonPastDueStatusFields,
  pendingCancelPairFromStripe,
} from '@/lib/billing/addon-subscription-status';
import {
  isPostgresMissingColumnError,
  missingPostgresColumnName,
} from '@/lib/postgres/missing-column-error';
import { openAccountClosure, planClosureSourceKey, reopenAccountClosure } from '@/lib/account-closure/sweep';
import { onFailedPaymentTransition, type FailedPaymentTransitionHandler } from '@/lib/billing/failed-payment/hook';
import { runFailedPaymentFlow } from '@/lib/billing/failed-payment/flag';
import {
  mapStripeFoundationSubscriptionToTenant,
  resolveFoundationCheckoutTenantStatus,
} from '@/lib/billing/foundation-checkout-session';
import { maybeSendServerFirstChargeConversion } from '@/lib/billing/tracking/server-first-charge';
import { signupActivationMetadataFromCheckoutSession } from '@/lib/billing/signup-addon-tier-params';

export { foundationTenantStatusFromCheckoutSession } from '@/lib/billing/foundation-checkout-session';
import {
  readFailedPaymentSettlement,
  recordInitialFailedPayment,
  settleFailedPaymentOnInvoicePaid,
} from '@/lib/billing/failed-payment/machine';
import {
  closeFoundationAccountForTrialEndPaymentFailure,
  isTrialEndFoundationPaymentFailure,
  tenantHasPaidFoundationCycleGrant,
} from '@/lib/billing/failed-payment/trial-end-failure';
import { resolveFailedPaymentStripeClient } from '@/lib/billing/failed-payment/stripe-client';
import type { FailedPaymentStripeClient } from '@/lib/billing/failed-payment/stripe-types';

export type AddonLineItemContext = {
  stripeSubscriptionStatus?: string | null;
  stripeSubscriptionId?: string | null;
};

export function stripeSubscriptionIdFrom(object: Record<string, any> | null | undefined): string | null {
  if (!object) return null;
  const sub = object.subscription;
  if (typeof sub === 'string' && sub.trim()) return sub.trim();
  if (sub && typeof sub === 'object' && typeof sub.id === 'string' && sub.id.trim()) return sub.id.trim();
  if (typeof object.id === 'string' && object.id.startsWith('sub_')) return object.id;
  return null;
}

export function invoicePriceIdsFrom(object: Record<string, any> | null | undefined): string[] {
  const lines = object?.lines?.data || object?.lines || [];
  if (!Array.isArray(lines)) return [];
  return lines
    .map((line: any) => line?.price?.id || line?.plan?.id)
    .filter((id: unknown): id is string => typeof id === 'string' && Boolean(id.trim()));
}

function notCancelledStatusFilter(query: any) {
  return query.or('subscription_status.is.null,subscription_status.neq.cancelled');
}

export async function syncAddonStatusAfterInvoice(
  supabaseAdmin: any,
  input: {
    stripeSubscriptionId?: string | null;
    outcome: 'succeeded' | 'failed';
    tenantId?: string | null;
    addonCatalogId?: string | null;
    priceIds?: string[] | null;
  },
) {
  const subscriptionId = (input.stripeSubscriptionId || '').trim();
  const fields = {
    ...(input.outcome === 'failed' ? addonPastDueStatusFields() : addonActivateStatusFields('active')),
    ...(subscriptionId ? { stripe_subscription_id: subscriptionId } : {}),
  };

  if (subscriptionId) {
    await notCancelledStatusFilter(
      supabaseAdmin
        .from('tenant_active_addons')
        .update(fields)
        .eq('stripe_subscription_id', subscriptionId)
        .eq('is_active', true),
    );
  }

  const tenantId = (input.tenantId || '').trim();
  if (!tenantId || !subscriptionId) {
    return { error: null, skipped: !subscriptionId };
  }

  let catalogIds = (input.addonCatalogId || '').trim() ? [(input.addonCatalogId || '').trim()] : [];
  if (!catalogIds.length && input.priceIds?.length) {
    for (const priceId of input.priceIds) {
      const { data: addon } = await supabaseAdmin
        .from('addon_catalog')
        .select('id')
        .eq('stripe_price_id', priceId)
        .maybeSingle();
      if (addon?.id) catalogIds.push(addon.id);
    }
  }
  catalogIds = [...new Set(catalogIds)];
  if (!catalogIds.length) {
    return { error: null, skipped: false };
  }

  let fillNull = supabaseAdmin
    .from('tenant_active_addons')
    .update(fields)
    .eq('tenant_id', tenantId)
    .eq('is_active', true)
    .is('stripe_subscription_id', null);
  fillNull = notCancelledStatusFilter(fillNull);
  if (catalogIds.length === 1) {
    fillNull = fillNull.eq('addon_catalog_id', catalogIds[0]);
  } else {
    fillNull = fillNull.in('addon_catalog_id', catalogIds);
  }
  return fillNull;
}

export async function deactivateAddonsForCancelledSubscription(
  supabaseAdmin: any,
  input: { tenantId: string; addonCatalogId?: string | null; stripeSubscriptionId?: string | null },
) {
  const payload = {
    ...addonDeactivateStatusFields(),
    deactivated_at: new Date().toISOString(),
    cancel_at_period_end: false,
    cancel_at: null,
  };
  if (input.stripeSubscriptionId) {
    await supabaseAdmin
      .from('tenant_active_addons')
      .update(payload)
      .eq('tenant_id', input.tenantId)
      .eq('stripe_subscription_id', input.stripeSubscriptionId);
  }
  if (input.addonCatalogId) {
    await supabaseAdmin
      .from('tenant_active_addons')
      .update(payload)
      .eq('tenant_id', input.tenantId)
      .eq('addon_catalog_id', input.addonCatalogId);
  }
  if (!input.stripeSubscriptionId && !input.addonCatalogId) {
    return supabaseAdmin
      .from('tenant_active_addons')
      .update(payload)
      .eq('tenant_id', input.tenantId);
  }
  return { error: null };
}

type AddonCancelRow = {
  id: string;
  addon_catalog_id?: string | null;
  tenant_id?: string | null;
  cancel_at_period_end?: boolean | null;
  cancel_at?: string | null;
  is_active?: boolean | null;
  stripe_cancel_event_created_at?: string | null;
};

function stripeEventCreatedToIso(eventCreatedAt: number | null | undefined): string | null {
  if (eventCreatedAt == null || !Number.isFinite(eventCreatedAt)) return null;
  return new Date(eventCreatedAt * 1000).toISOString();
}

function isStaleStripeCancelEvent(
  storedEventAt: string | null | undefined,
  eventCreatedAt: number | null | undefined,
): boolean {
  const incoming = stripeEventCreatedToIso(eventCreatedAt);
  if (!incoming || !storedEventAt) return false;
  const storedMs = Date.parse(storedEventAt);
  const incomingMs = Date.parse(incoming);
  if (Number.isNaN(storedMs) || Number.isNaN(incomingMs)) return false;
  return incomingMs < storedMs;
}

export function shouldFallbackStripeCancelGuardColumn(
  error: { code?: string; message?: string } | null | undefined,
  opts: { includesGuardColumn?: boolean; updatingGuardColumn?: boolean } = {},
): boolean {
  if (!isPostgresMissingColumnError(error)) return false;
  const missing = missingPostgresColumnName(error);
  if (missing === 'stripe_cancel_event_created_at') return true;
  if (missing) return false;
  if (opts.updatingGuardColumn) return true;
  return opts.includesGuardColumn === true;
}

function applyOptimisticCancelFilters(query: any, row: AddonCancelRow) {
  if (row.cancel_at_period_end == null) {
    query = query.is('cancel_at_period_end', null);
  } else {
    query = query.eq('cancel_at_period_end', row.cancel_at_period_end);
  }
  if (row.cancel_at == null) {
    query = query.is('cancel_at', null);
  } else {
    query = query.eq('cancel_at', row.cancel_at);
  }
  return query;
}

function cancelFlagsDiffer(stored: unknown, next: boolean): boolean {
  if (stored == null) return true;
  return (stored === true) !== next;
}

function cancelInstantsDiffer(stored: unknown, next: string | null): boolean {
  if (stored == null && next == null) return false;
  if (stored == null || next == null) return true;
  const left = Date.parse(String(stored));
  const right = Date.parse(next);
  if (Number.isNaN(left) || Number.isNaN(right)) return String(stored) !== next;
  return left !== right;
}

async function readActiveAddonRows(
  supabaseAdmin: any,
  filter: { stripeSubscriptionId?: string | null; tenantId?: string | null; addonCatalogId?: string | null },
): Promise<{ rows: AddonCancelRow[]; error: string | null; cancelEventGuardAvailable: boolean }> {
  const baseSelect = 'id, addon_catalog_id, tenant_id, is_active, cancel_at_period_end, cancel_at';
  const guardedSelect = `${baseSelect}, stripe_cancel_event_created_at`;

  const buildQuery = (select: string) => {
    let query = supabaseAdmin
      .from('tenant_active_addons')
      .select(select)
      .eq('is_active', true);
    if (filter.stripeSubscriptionId) {
      query = query.eq('stripe_subscription_id', filter.stripeSubscriptionId);
    } else if (filter.tenantId && filter.addonCatalogId) {
      query = query.eq('tenant_id', filter.tenantId).eq('addon_catalog_id', filter.addonCatalogId);
    }
    return query;
  };

  if (!filter.stripeSubscriptionId && !(filter.tenantId && filter.addonCatalogId)) {
    return { rows: [], error: null, cancelEventGuardAvailable: true };
  }

  let cancelEventGuardAvailable = true;
  let { data, error } = await buildQuery(guardedSelect);
  if (error && shouldFallbackStripeCancelGuardColumn(error, { includesGuardColumn: true })) {
    cancelEventGuardAvailable = false;
    ({ data, error } = await buildQuery(baseSelect));
  }
  if (error) {
    return { rows: [], error: error.message || 'Failed to read bolt-on cancel state', cancelEventGuardAvailable };
  }
  const rows = (Array.isArray(data) ? data : data ? [data] : []).filter((row) => row?.id && row.is_active !== false);
  return { rows, error: null, cancelEventGuardAvailable };
}

/**
 * Persist cancel_at_period_end / cancel_at after the existing activate path.
 * Entitlement stays on. Audit rows are written only when the stored pair changes
 * into or out of a pending cancel (or the pending timestamp changes).
 * PostgREST has no IS DISTINCT FROM, so the comparison is done on the row we just read.
 */
export async function syncBoltOnPendingCancellation(
  supabaseAdmin: any,
  dataObject: Record<string, any>,
  options: { eventCreatedAt?: number | null } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const eventCreatedAt = options.eventCreatedAt ?? null;
  const eventCreatedIso = stripeEventCreatedToIso(eventCreatedAt);
  const pair = pendingCancelPairFromStripe(dataObject);
  const metadata = dataObject.metadata || {};
  const stripeSubscriptionId = (typeof dataObject.id === 'string' && dataObject.id.startsWith('sub_'))
    ? dataObject.id
    : stripeSubscriptionIdFrom(dataObject);
  const tenantId = typeof metadata.tenant_id === 'string' ? metadata.tenant_id : null;
  const addonCatalogId = typeof metadata.addon_catalog_id === 'string' ? metadata.addon_catalog_id : null;

  const loaded = await readActiveAddonRows(
    supabaseAdmin,
    stripeSubscriptionId ? { stripeSubscriptionId } : { tenantId, addonCatalogId },
  );
  if (loaded.error) return { ok: false, error: loaded.error };

  let cancelEventGuardAvailable = loaded.cancelEventGuardAvailable;

  for (const row of loaded.rows) {
    if (cancelEventGuardAvailable && isStaleStripeCancelEvent(row.stripe_cancel_event_created_at, eventCreatedAt)) {
      continue;
    }

    const flagChanged = cancelFlagsDiffer(row.cancel_at_period_end, pair.cancel_at_period_end);
    const atChanged = cancelInstantsDiffer(row.cancel_at, pair.cancel_at);
    if (!flagChanged && !atChanged) continue;

    const wasPending = row.cancel_at_period_end === true || (row.cancel_at != null && row.cancel_at !== '');
    const updatePayload: Record<string, unknown> = {
      cancel_at_period_end: pair.cancel_at_period_end,
      cancel_at: pair.cancel_at,
    };
    if (eventCreatedIso && cancelEventGuardAvailable) {
      updatePayload.stripe_cancel_event_created_at = eventCreatedIso;
    }

    const runOptimisticUpdate = async (payload: Record<string, unknown>) => {
      let updateQuery = supabaseAdmin
        .from('tenant_active_addons')
        .update(payload)
        .eq('id', row.id);
      updateQuery = applyOptimisticCancelFilters(updateQuery, row);
      return updateQuery.select('id');
    };

    let { data: updatedRows, error: updateError } = await runOptimisticUpdate(updatePayload);
    if (
      updateError
      && shouldFallbackStripeCancelGuardColumn(updateError, { updatingGuardColumn: 'stripe_cancel_event_created_at' in updatePayload })
    ) {
      cancelEventGuardAvailable = false;
      loaded.cancelEventGuardAvailable = false;
      const { stripe_cancel_event_created_at: _drop, ...withoutGuard } = updatePayload;
      ({ data: updatedRows, error: updateError } = await runOptimisticUpdate(withoutGuard));
    }
    if (updateError) {
      return { ok: false, error: updateError.message || 'Failed to store bolt-on cancel state' };
    }
    const applied = Array.isArray(updatedRows) ? updatedRows.length > 0 : Boolean(updatedRows);
    if (!applied) continue;

    const movedIntoPending = pair.cancel_at_period_end && (!wasPending || atChanged);
    const movedOutOfPending = wasPending && !pair.cancel_at_period_end;
    if (!movedIntoPending && !movedOutOfPending) continue;

    const catalogId = row.addon_catalog_id || addonCatalogId || row.id;
    const audit = movedIntoPending
      ? {
          tenant_id: row.tenant_id || tenantId,
          addon_catalog_id: row.addon_catalog_id || addonCatalogId,
          action: 'addon_cancel_scheduled',
          new_value: {
            cancel_at: pair.cancel_at,
            cancel_at_period_end: true,
            stripe_subscription_id: stripeSubscriptionId,
          },
          summary: pair.cancel_at
            ? `Scheduled cancellation of ${catalogId} at ${pair.cancel_at}`
            : `Scheduled cancellation of ${catalogId}`,
        }
      : {
          tenant_id: row.tenant_id || tenantId,
          addon_catalog_id: row.addon_catalog_id || addonCatalogId,
          action: 'addon_cancel_unscheduled',
          old_value: {
            cancel_at: row.cancel_at ?? null,
            cancel_at_period_end: true,
            stripe_subscription_id: stripeSubscriptionId,
          },
          summary: `Cleared scheduled cancellation of ${catalogId}`,
        };

    const { error: auditError } = await supabaseAdmin.from('addon_audit_log').insert(audit);
    if (auditError) {
      await supabaseAdmin
        .from('tenant_active_addons')
        .update({
          cancel_at_period_end: row.cancel_at_period_end ?? null,
          cancel_at: row.cancel_at ?? null,
        })
        .eq('id', row.id);
      return { ok: false, error: auditError.message || 'Failed to record bolt-on cancel audit' };
    }
  }

  return { ok: true };
}

export type StripeBillingEvent = {
  id?: string;
  type?: string;
  created?: number;
  data?: { object?: Record<string, any> };
};

export type StripeWebhookDeps = {
  supabaseAdmin: any;
  stripe?: {
    subscriptions: {
      retrieve: (id: string) => Promise<{ status?: string | null; trial_end?: number | null }>;
    };
  };
  allocateRollingCredits?: (
    tenantId: string,
    featureId: string,
    quantity: number,
    addonCatalogId?: string,
    options?: { sectorTag?: string; billingPeriodStart?: string },
  ) => Promise<{ id?: string } | void>;
  now?: Date;
  failedPaymentStripe?: FailedPaymentStripeClient;
  onFailedPaymentTransition?: FailedPaymentTransitionHandler;
};

export type StripeWebhookResult = {
  status: number;
  body: Record<string, any>;
};

type ActivateBoltOnResult = {
  ok: boolean;
  addonId?: string;
  oneOff?: boolean;
  alreadyGranted?: boolean;
  retry?: boolean;
  error?: string;
};

function isUniqueViolation(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (String(error.code ?? '') === '23505') return true;
  return /duplicate key|unique constraint/i.test(String(error.message ?? ''));
}

async function allocateCreditOrSkipDuplicate(
  allocateRollingCredits: NonNullable<StripeWebhookDeps['allocateRollingCredits']>,
  tenantId: string,
  featureId: string,
  quantity: number,
  addonCatalogId?: string,
  options?: { sectorTag?: string; billingPeriodStart?: string },
): Promise<{ duplicate: boolean; id?: string }> {
  try {
    const row = await allocateRollingCredits(tenantId, featureId, quantity, addonCatalogId, options);
    return { duplicate: false, id: row?.id };
  } catch (err: any) {
    if (isUniqueViolation(err)) return { duplicate: true };
    throw err;
  }
}

async function grantOneOffPackWithoutRpc(options: {
  supabaseAdmin: any;
  tenantId: string;
  addonCatalogId: string;
  stripeSessionId?: string | null;
  auditRow: Record<string, any>;
  credits: Array<{ feature_id: string; quantity: number }>;
  allocateRollingCredits: NonNullable<StripeWebhookDeps['allocateRollingCredits']>;
}): Promise<{ ok: true } | { ok: false; retry: true; error: string }> {
  const sessionId = (options.stripeSessionId || '').trim();
  const { error: auditError } = await options.supabaseAdmin
    .from('addon_audit_log')
    .insert(options.auditRow);

  if (auditError && !isUniqueViolation(auditError)) {
    console.error('[Stripe Webhook] One-off audit insert failed:', auditError);
    return {
      ok: false,
      retry: true,
      error: auditError.message || 'Failed to record one-off pack grant',
    };
  }

  for (const credit of options.credits) {
    try {
      const sectorTag = sessionId ? oneOffGrantSectorTag(sessionId, credit.feature_id) : undefined;
      await allocateCreditOrSkipDuplicate(
        options.allocateRollingCredits,
        options.tenantId,
        credit.feature_id,
        credit.quantity,
        options.addonCatalogId,
        sectorTag ? { sectorTag } : undefined,
      );
    } catch (allocErr: any) {
      console.error('[Stripe Webhook] One-off allocation failed; credits remain idempotent for retry:', allocErr);
      return {
        ok: false,
        retry: true,
        error: allocErr?.message || 'Failed to allocate one-off credits',
      };
    }
  }

  return { ok: true };
}

function isMissingRpc(error: any): boolean {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? '');
  return code === 'PGRST202' || code === '42883' || /could not find the function/i.test(message);
}

type AddonActivationOutcome = 'inserted' | 'reactivated' | 'already_active';

type AddonActivationResult =
  | { ok: true; outcome: AddonActivationOutcome; id?: string }
  | { ok: false; retry: true; error: string };

function readActivationOutcome(data: any): AddonActivationOutcome | null {
  const payload = Array.isArray(data) ? data[0] : data;
  const outcome = payload?.outcome;
  if (outcome === 'inserted' || outcome === 'reactivated' || outcome === 'already_active') return outcome;
  return null;
}

async function listFirstActiveAddon(supabaseAdmin: any, tenantId: string, addonCatalogId: string) {
  const { data, error } = await supabaseAdmin
    .from('tenant_active_addons')
    .select('id, is_active, created_at, stripe_subscription_id, stripe_subscription_item_id, subscription_status, feature_id, price_paid_pence')
    .eq('tenant_id', tenantId)
    .eq('addon_catalog_id', addonCatalogId)
    .eq('is_active', true)
    .order('created_at', { ascending: true })
    .limit(1);
  const row = Array.isArray(data) ? data[0] : data || null;
  return { row: row || null, error };
}

async function findRepeatableExtraKnowledgeRow(
  supabaseAdmin: any,
  tenantId: string,
  addonCatalogId: string,
  stripeSubscriptionId: string | null,
  subscriptionItemId: string | null,
) {
  const base = supabaseAdmin
    .from('tenant_active_addons')
    .select('id, is_active, created_at, stripe_subscription_id, stripe_subscription_item_id, subscription_status, feature_id, price_paid_pence')
    .eq('tenant_id', tenantId)
    .eq('addon_catalog_id', addonCatalogId)
    .eq('is_active', true);

  const trimmedItem = (subscriptionItemId || '').trim();
  if (trimmedItem) {
    const byItem = await base
      .eq('stripe_subscription_item_id', trimmedItem)
      .order('created_at', { ascending: true })
      .limit(1);
    if (byItem.error) return { row: null, error: byItem.error };
    const row = Array.isArray(byItem.data) ? byItem.data[0] : byItem.data || null;
    if (row) return { row, error: null };
  }

  const trimmedSub = (stripeSubscriptionId || '').trim();
  if (trimmedSub) {
    const bySub = await base
      .eq('stripe_subscription_id', trimmedSub)
      .order('created_at', { ascending: true })
      .limit(1);
    if (bySub.error) return { row: null, error: bySub.error };
    const row = Array.isArray(bySub.data) ? bySub.data[0] : bySub.data || null;
    return { row: row || null, error: null };
  }

  return { row: null, error: null };
}

async function fallbackActivateTenantAddon(options: {
  supabaseAdmin: any;
  tenantId: string;
  addonCatalogId: string;
  featureId: string | null;
  subscriptionStatus: string;
  stripeSubscriptionId: string | null;
  subscriptionItemId: string | null;
  pricePaidPence: number | null;
}): Promise<AddonActivationResult> {
  const statusFields = addonActivateStatusFields(options.subscriptionStatus);

  if (isRepeatableAddonCatalogId(options.addonCatalogId)) {
    const listed = await findRepeatableExtraKnowledgeRow(
      options.supabaseAdmin,
      options.tenantId,
      options.addonCatalogId,
      options.stripeSubscriptionId,
      options.subscriptionItemId,
    );
    if (listed.error) {
      if (isUniqueViolation(listed.error)) return { ok: true, outcome: 'already_active' };
      return { ok: false, retry: true, error: listed.error.message || 'Failed to read active bolt-on' };
    }
    if (listed.row) {
      const { error: updateErr } = await options.supabaseAdmin
        .from('tenant_active_addons')
        .update({
          ...statusFields,
          deactivated_at: null,
          price_paid_pence: options.pricePaidPence ?? listed.row.price_paid_pence ?? null,
          feature_id: options.featureId || listed.row.feature_id || null,
          stripe_subscription_id: listed.row.stripe_subscription_id || options.stripeSubscriptionId,
          stripe_subscription_item_id: listed.row.stripe_subscription_item_id || options.subscriptionItemId,
        })
        .eq('id', listed.row.id);
      if (updateErr) {
        if (isUniqueViolation(updateErr)) return { ok: true, outcome: 'already_active', id: listed.row.id };
        return { ok: false, retry: true, error: updateErr.message || 'Failed to refresh active bolt-on' };
      }
      return { ok: true, outcome: 'already_active', id: listed.row.id };
    }
  }

  const listed = await listFirstActiveAddon(options.supabaseAdmin, options.tenantId, options.addonCatalogId);
  if (listed.error) {
    if (isUniqueViolation(listed.error)) return { ok: true, outcome: 'already_active' };
    return { ok: false, retry: true, error: listed.error.message || 'Failed to read active bolt-on' };
  }

  if (listed.row) {
    const { error: updateErr } = await options.supabaseAdmin
      .from('tenant_active_addons')
      .update({
        ...statusFields,
        deactivated_at: null,
        price_paid_pence: options.pricePaidPence ?? listed.row.price_paid_pence ?? null,
        feature_id: options.featureId || listed.row.feature_id || null,
        stripe_subscription_id: listed.row.stripe_subscription_id || options.stripeSubscriptionId,
        stripe_subscription_item_id: listed.row.stripe_subscription_item_id || options.subscriptionItemId,
      })
      .eq('id', listed.row.id);
    if (updateErr) {
      if (isUniqueViolation(updateErr)) return { ok: true, outcome: 'already_active' };
      return { ok: false, retry: true, error: updateErr.message || 'Failed to refresh active bolt-on' };
    }
    return { ok: true, outcome: 'already_active', id: listed.row.id };
  }

  const { error: insertErr } = await options.supabaseAdmin.from('tenant_active_addons').insert({
    tenant_id: options.tenantId,
    addon_catalog_id: options.addonCatalogId,
    feature_id: options.featureId,
    quantity: 1,
    ...statusFields,
    activated_at: new Date().toISOString(),
    stripe_subscription_item_id: options.subscriptionItemId,
    stripe_subscription_id: options.stripeSubscriptionId,
    price_paid_pence: options.pricePaidPence,
  });
  if (insertErr) {
    if (isUniqueViolation(insertErr)) return { ok: true, outcome: 'already_active' };
    return { ok: false, retry: true, error: insertErr.message || 'Failed to insert active bolt-on' };
  }
  return { ok: true, outcome: 'inserted' };
}

async function activateTenantAddonRecord(options: {
  supabaseAdmin: any;
  tenantId: string;
  addonCatalogId: string;
  featureId: string | null;
  subscriptionStatus: string | null;
  stripeSubscriptionId: string | null;
  subscriptionItemId: string | null;
  pricePaidPence: number | null;
}): Promise<AddonActivationResult> {
  const subscriptionStatus = addonActivateStatusFields(options.subscriptionStatus).subscription_status;
  const { data, error } = await options.supabaseAdmin.rpc('activate_tenant_addon', {
    p_tenant_id: options.tenantId,
    p_addon_catalog_id: options.addonCatalogId,
    p_feature_id: options.featureId,
    p_subscription_status: subscriptionStatus,
    p_stripe_subscription_id: options.stripeSubscriptionId,
    p_stripe_subscription_item_id: options.subscriptionItemId,
    p_price_paid_pence: options.pricePaidPence,
  });

  if (error && isMissingRpc(error)) {
    console.error(
      `[Stripe Webhook] activate_tenant_addon RPC is missing (${error.code || 'unknown'}); falling back to a list read`,
    );
    return fallbackActivateTenantAddon({ ...options, subscriptionStatus });
  }
  if (error) {
    console.error(
      `[Stripe Webhook] activate_tenant_addon failed (${error.code || 'unknown'})`,
    );
    return { ok: false, retry: true, error: error.message || 'activate_tenant_addon failed' };
  }

  const outcome = readActivationOutcome(data);
  if (!outcome) {
    return { ok: false, retry: true, error: 'activate_tenant_addon returned no outcome' };
  }
  const payload = Array.isArray(data) ? data[0] : data;
  return { ok: true, outcome, id: payload?.id };
}

function creditLines(voiceMinutes: number, smsCount: number, messagesCount: number) {
  const credits: Array<{ feature_id: string; quantity: number }> = [];
  if (voiceMinutes > 0) credits.push({ feature_id: 'voice_minutes', quantity: voiceMinutes });
  if (smsCount > 0) credits.push({ feature_id: 'sms_messages', quantity: smsCount });
  if (messagesCount > 0) credits.push({ feature_id: 'whatsapp_messages', quantity: messagesCount });
  return credits;
}

async function tryGrantOneOffAtomically(options: {
  supabaseAdmin: any;
  tenantId: string;
  addonCatalogId: string;
  stripeSessionId?: string | null;
  auditNewValue: Record<string, any>;
  auditSummary: string;
  credits: Array<{ feature_id: string; quantity: number }>;
}): Promise<{ used: boolean; alreadyGranted?: boolean; retry?: boolean; error?: string }> {
  const { data, error } = await options.supabaseAdmin.rpc('grant_one_off_pack', {
    p_tenant_id: options.tenantId,
    p_addon_catalog_id: options.addonCatalogId,
    p_stripe_session_id: options.stripeSessionId || null,
    p_audit_new_value: options.auditNewValue,
    p_audit_summary: options.auditSummary,
    p_credits: options.credits,
  });
  if (error && isMissingRpc(error)) return { used: false };
  if (error) {
    return { used: true, retry: true, error: error.message || 'Atomic one-off grant failed' };
  }
  if (data?.already_granted) return { used: true, alreadyGranted: true };
  return { used: true };
}

async function syncChannelFlags(supabaseAdmin: any, tenantId: string) {
  await supabaseAdmin.rpc('sync_tenant_channel_flags', { p_tenant_id: tenantId });
}

function metadataNumber(metadata: Record<string, any> | undefined, ...keys: string[]): number | null {
  if (!metadata) return null;
  for (const key of keys) {
    if (metadata[key] !== undefined && metadata[key] !== null && metadata[key] !== '') {
      const value = Number(metadata[key]);
      if (!Number.isNaN(value)) return value;
    }
  }
  return null;
}

export async function processAddonLineItems(
  supabaseAdmin: any,
  tenantId: string,
  lineItems: any[],
  action: 'activate' | 'deactivate',
  allocateRollingCredits: StripeWebhookDeps['allocateRollingCredits'],
  context: AddonLineItemContext = {},
) {
  for (const item of lineItems) {
    const priceId = item.price?.id || item.plan?.id;
    if (!priceId) continue;

    const { data: addon } = await supabaseAdmin
      .from('addon_catalog')
      .select('id, category, monthly_price_pence, included_voice_minutes, included_sms, included_messages, included_data_chunks')
      .eq('stripe_price_id', priceId)
      .maybeSingle();

    if (!addon) continue;

    const featureId = mapAddonCategoryToFeatureId(addon.category);
    const pricePaidPence = resolvePricePaidPence({
      stripeUnitAmount: item.price?.unit_amount ?? item.plan?.amount ?? null,
      cataloguePricePence: addon.monthly_price_pence,
    });

    if (action === 'activate') {
      const stripeSubscriptionId = stripeSubscriptionIdFrom(item) || context.stripeSubscriptionId || null;
      const activated = await activateTenantAddonRecord({
        supabaseAdmin,
        tenantId,
        addonCatalogId: addon.id,
        featureId,
        subscriptionStatus: context.stripeSubscriptionStatus || null,
        stripeSubscriptionId,
        subscriptionItemId: item.id || null,
        pricePaidPence,
      });
      if (!activated.ok) {
        await syncChannelFlags(supabaseAdmin, tenantId);
        return { ok: false, retry: true, error: activated.error };
      }

      const freshActivation = activated.outcome === 'inserted' || activated.outcome === 'reactivated';
      const billingPeriodStart = new Date().toISOString();
      const activationInvoiceKey = stripeSubscriptionId || item.id || addon.id;
      if (freshActivation) {
        if (addon.included_voice_minutes > 0) {
          await allocateRollingCredits?.(tenantId, 'voice_minutes', addon.included_voice_minutes, addon.id, {
            sectorTag: invoiceAddonGrantSectorTag(activationInvoiceKey, addon.id, 'voice_minutes'),
            billingPeriodStart,
          });
        }
        if (addon.included_sms > 0) {
          await allocateRollingCredits?.(tenantId, 'sms_messages', addon.included_sms, addon.id, {
            sectorTag: invoiceAddonGrantSectorTag(activationInvoiceKey, addon.id, 'sms_messages'),
            billingPeriodStart,
          });
        }
        if (addon.included_messages > 0) {
          await allocateRollingCredits?.(tenantId, 'whatsapp_messages', addon.included_messages, addon.id, {
            sectorTag: invoiceAddonGrantSectorTag(activationInvoiceKey, addon.id, 'whatsapp_messages'),
            billingPeriodStart,
          });
        }
        await supabaseAdmin.from('addon_audit_log').insert({
          tenant_id: tenantId,
          addon_catalog_id: addon.id,
          action: 'addon_activated',
          new_value: { stripe_price_id: priceId, stripe_item_id: item.id, price_paid_pence: pricePaidPence, custom_price_pence: pricePaidPence },
          summary: `Activated ${addon.id} via Stripe subscription.`,
        });
      }
    } else if (action === 'deactivate') {
      await supabaseAdmin
        .from('tenant_active_addons')
        .update({
          ...addonDeactivateStatusFields(),
          deactivated_at: new Date().toISOString(),
        })
        .eq('tenant_id', tenantId)
        .eq('addon_catalog_id', addon.id);

      await supabaseAdmin.from('addon_audit_log').insert({
        tenant_id: tenantId,
        addon_catalog_id: addon.id,
        action: 'addon_deactivated',
        old_value: { stripe_price_id: priceId },
        summary: `Deactivated ${addon.id} due to subscription cancellation.`,
      });
    }
  }

  await syncChannelFlags(supabaseAdmin, tenantId);
  return { ok: true };
}

async function activateBoltOnByCatalogId(options: {
  supabaseAdmin: any;
  tenantId: string;
  addonCatalogId: string;
  metadata?: Record<string, any>;
  subscriptionItemId?: string | null;
  stripeSubscriptionId?: string | null;
  stripeSubscriptionStatus?: string | null;
  stripeSessionId?: string | null;
  stripeUnitAmount?: number | null;
  allocateRollingCredits: StripeWebhookDeps['allocateRollingCredits'];
}): Promise<ActivateBoltOnResult> {
  const {
    supabaseAdmin,
    tenantId,
    addonCatalogId,
    metadata = {},
    subscriptionItemId,
    stripeSubscriptionId,
    stripeSubscriptionStatus,
    stripeSessionId,
    stripeUnitAmount,
    allocateRollingCredits,
  } = options;

  const { data: addon } = await supabaseAdmin
    .from('addon_catalog')
    .select('*')
    .eq('id', addonCatalogId)
    .maybeSingle();

  if (!addon) return { ok: false };
  if (!addon.is_active) {
    console.warn(`[Stripe Webhook] Notice: Processing fulfillment for retired addon_catalog item: ${addonCatalogId}`);
  }

  const customPricePence = metadataNumber(metadata, 'custom_price_pence', 'price_pence');
  const customVoiceMinutes = metadataNumber(metadata, 'custom_voice_minutes', 'voice_minutes');
  const customSms = metadataNumber(metadata, 'custom_sms', 'sms');
  const voiceMinutes = customVoiceMinutes !== null ? customVoiceMinutes : (addon.included_voice_minutes || 0);
  const smsCount = customSms !== null ? customSms : (addon.included_sms || 0);
  const messagesCount = addon.included_messages || 0;
  const isOneOff = metadata.is_one_off === 'true' || addon.category === 'sms_pack' || addon.category === 'voice_pack';
  const pricePaidPence = resolvePricePaidPence({
    customPricePence,
    stripeUnitAmount: stripeUnitAmount ?? null,
    cataloguePricePence: addon.monthly_price_pence,
  });

  const featureId = mapAddonCategoryToFeatureId(addon.category);

  const auditRow = {
    tenant_id: tenantId,
    addon_catalog_id: addon.id,
    action: isOneOff ? 'one_off_addon_purchased' : 'addon_activated',
    new_value: {
      is_one_off: isOneOff,
      custom_price_pence: customPricePence ?? pricePaidPence,
      price_paid_pence: pricePaidPence,
      voice_minutes: voiceMinutes,
      sms: smsCount,
      auto_topup: metadata.auto_topup === 'true',
      auto_topup_threshold: metadata.auto_topup_threshold || null,
      stripe_subscription_id: stripeSubscriptionId || subscriptionItemId || null,
      stripe_session_id: stripeSessionId,
    },
    summary: isOneOff
      ? (addon.category === 'voice_pack'
          ? `Purchased one-off pack of ${voiceMinutes} voice minutes for £${((customPricePence || addon.monthly_price_pence) / 100).toFixed(2)} (valid for 3 months).`
          : `Purchased one-off pack of ${smsCount} SMS messages for £${((customPricePence || addon.monthly_price_pence) / 100).toFixed(2)} (valid for 3 months).`)
      : `Activated ${addon.id} (${voiceMinutes} voice mins, ${smsCount} SMS) via Stripe checkout.`,
  };

  const oneOffCredits = creditLines(voiceMinutes, smsCount, messagesCount);
  let freshActivation = false;

  if (isOneOff) {
    const atomic = await tryGrantOneOffAtomically({
      supabaseAdmin,
      tenantId,
      addonCatalogId: addon.id,
      stripeSessionId,
      auditNewValue: auditRow.new_value,
      auditSummary: auditRow.summary,
      credits: oneOffCredits,
    });
    if (atomic.used) {
      if (atomic.retry) {
        return {
          ok: false,
          retry: true,
          oneOff: true,
          addonId: addon.id,
          error: atomic.error || 'Failed to grant one-off pack',
        };
      }
      if (atomic.alreadyGranted) {
        return { ok: true, alreadyGranted: true, addonId: addon.id, oneOff: true };
      }
    } else {
      const jsGrant = await grantOneOffPackWithoutRpc({
        supabaseAdmin,
        tenantId,
        addonCatalogId: addon.id,
        stripeSessionId,
        auditRow,
        credits: oneOffCredits,
        allocateRollingCredits: allocateRollingCredits || allocateRollingCreditsDefault,
      });
      if (!jsGrant.ok) {
        return {
          ok: false,
          retry: true,
          oneOff: true,
          addonId: addon.id,
          error: jsGrant.error,
        };
      }
    }
  } else {
    const activated = await activateTenantAddonRecord({
      supabaseAdmin,
      tenantId,
      addonCatalogId: addon.id,
      featureId,
      subscriptionStatus: stripeSubscriptionStatus || null,
      stripeSubscriptionId: stripeSubscriptionId || null,
      subscriptionItemId: subscriptionItemId ?? null,
      pricePaidPence,
    });
    if (!activated.ok) {
      return {
        ok: false,
        retry: true,
        addonId: addon.id,
        error: activated.error,
      };
    }
    freshActivation = activated.outcome === 'inserted' || activated.outcome === 'reactivated';
  }

  if (!isOneOff && freshActivation) {
    const billingPeriodStart = new Date().toISOString();
    const activationKey = stripeSubscriptionId || stripeSessionId || addon.id;
    for (const credit of oneOffCredits) {
      await allocateRollingCredits?.(tenantId, credit.feature_id, credit.quantity, addon.id, {
        sectorTag: invoiceAddonGrantSectorTag(activationKey, addon.id, credit.feature_id),
        billingPeriodStart,
      });
    }
  }

  await syncChannelFlags(supabaseAdmin, tenantId);

  const autoTopupPatch = autoTopupTenantPatch({
    category: addon.category,
    autoTopup: metadata.auto_topup === 'true',
    threshold: parseInt(metadata.auto_topup_threshold || '10', 10),
    voiceMinutes,
    sms: smsCount,
    pricePence: customPricePence || addon.monthly_price_pence,
    monthlyCapPence: metadata.auto_topup_monthly_cap_pence
      ? parseInt(metadata.auto_topup_monthly_cap_pence, 10)
      : null,
  });
  if (autoTopupPatch) {
    await supabaseAdmin.from('tenants').update(autoTopupPatch).eq('id', tenantId);
  }

  if (!isOneOff && freshActivation) {
    await supabaseAdmin.from('addon_audit_log').insert(auditRow);
  }

  return { ok: true, addonId: addon.id, oneOff: isOneOff };
}

const PLAN_VOICE_GRANT_PREFIX = 'plan_voice:';

const BASE_PLAN_TIER_IDS = foundationCatalogTierIds();

export function invoiceContainsBasePlanPrice(
  invoice: Record<string, any>,
  basePlanPriceIds: string[],
): boolean {
  if (!basePlanPriceIds.length) return false;
  const onInvoice = new Set(invoicePriceIdsFrom(invoice));
  return basePlanPriceIds.some((id) => onInvoice.has(id));
}

export async function setStripeCustomerIdOnTenantIfEmpty(
  supabaseAdmin: { from: (table: string) => any },
  tenantId: string,
  stripeCustomerId: string | null | undefined,
): Promise<void> {
  const id = typeof stripeCustomerId === 'string' ? stripeCustomerId.trim() : '';
  if (!id) return;
  await supabaseAdmin
    .from('tenants')
    .update({ stripe_customer_id: id })
    .eq('id', tenantId)
    .is('stripe_customer_id', null);
}

export async function loadTierIncludedVoiceMinutes(
  supabaseAdmin: { from: (table: string) => any },
  planTier: string,
): Promise<number | null> {
  const catalogTier = resolveEntitlementCatalogTierId(planTier);
  const tierIds = [...new Set([catalogTier, ...BASE_PLAN_TIER_IDS])];
  for (const tierId of tierIds) {
    const { data: entitlement, error: entitlementError } = await supabaseAdmin
      .from('tier_entitlements')
      .select('limit_value')
      .eq('tier_id', tierId)
      .eq('feature_id', 'voice_minutes')
      .maybeSingle();
    if (entitlementError) {
      throw new Error(entitlementError.message || 'Could not read the plan voice allowance');
    }
    if (!entitlement) {
      continue;
    }
    const raw = entitlement.limit_value;
    if (raw === null || raw === undefined) {
      continue;
    }
    const minutes = Number(raw);
    if (Number.isFinite(minutes) && minutes > 0) {
      return minutes;
    }
  }
  return foundationVoiceMinutesCap();
}

async function loadBasePlanStripePriceIds(
  supabaseAdmin: { from: (table: string) => any },
  planTier: string,
): Promise<string[]> {
  const tierIds = [...new Set([planTier, ...BASE_PLAN_TIER_IDS])];
  const { data, error } = await supabaseAdmin
    .from('subscription_tiers')
    .select('id, stripe_price_id')
    .in('id', tierIds);
  if (error) {
    throw new Error(error.message || 'Could not read base plan Stripe prices');
  }
  return (data || [])
    .map((row: { stripe_price_id?: string | null }) => row.stripe_price_id)
    .filter((id: unknown): id is string => typeof id === 'string' && Boolean(id.trim()));
}

/**
 * Stripe fires invoice.payment_succeeded for £0 trial signup invoices
 * (billing_reason subscription_create). Those must not downgrade trialing tenants to active.
 */
export function subscriptionStatusAfterSuccessfulInvoice(
  invoice: Record<string, unknown>,
): 'active' | 'trialing' {
  const billingReason = String(invoice.billing_reason ?? '');
  const amountPaid = Number(invoice.amount_paid ?? invoice.total ?? 0);
  if (billingReason === 'subscription_create' && amountPaid === 0) {
    return 'trialing';
  }
  return 'active';
}

/** Monthly bolt-on and plan voice grants run only on subscription renewal invoices. */
export function isSubscriptionRenewalInvoice(invoice: Record<string, unknown>): boolean {
  return String(invoice.billing_reason ?? '') === 'subscription_cycle';
}

/** One-off pack checkouts emit manual invoices — credits are granted on checkout.session.completed. */
export function shouldAcknowledgeNonSubscriptionInvoice(
  invoice: Record<string, unknown>,
): boolean {
  const billingReason = String(invoice.billing_reason ?? '');
  const subscriptionId = stripeSubscriptionIdFrom(invoice);
  // One-off pack checkouts emit manual invoices with no subscription.
  if (billingReason === 'manual' && !subscriptionId) return true;
  if (
    !subscriptionId
    && billingReason !== 'subscription_create'
    && billingReason !== 'subscription_cycle'
  ) {
    return true;
  }
  return false;
}

/**
 * Monthly Foundation (and any other plan with included voice minutes) renewal.
 * Signup already grants the first block from checkout. A repeated delivery of
 * the same invoice does not grant again.
 */
export async function grantPlanVoiceMinutesForRenewal(
  supabaseAdmin: any,
  tenantId: string,
  invoice: Record<string, any>,
  allocateRollingCredits: NonNullable<StripeWebhookDeps['allocateRollingCredits']>,
): Promise<{ granted: boolean; minutes: number; reason: string }> {
  const billingReason = String(invoice.billing_reason || '');
  if (billingReason === 'subscription_create') {
    return { granted: false, minutes: 0, reason: 'signup_invoice' };
  }
  if (billingReason !== 'subscription_cycle') {
    return { granted: false, minutes: 0, reason: 'not_subscription_cycle' };
  }

  const invoiceId = typeof invoice.id === 'string' ? invoice.id.trim() : '';
  if (!invoiceId) {
    return { granted: false, minutes: 0, reason: 'no_invoice_id' };
  }
  const periodStartUnix = invoice.lines?.data?.[0]?.period?.start ?? invoice.period_start;
  const sectorTag = `${PLAN_VOICE_GRANT_PREFIX}${invoiceId}`;

  const { data: existing, error: existingError } = await supabaseAdmin
    .from('usage_ledger')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('feature_id', 'voice_minutes')
    .eq('usage_type', 'allocation')
    .eq('sector_tag', sectorTag)
    .limit(1)
    .maybeSingle();
  if (existingError) {
    throw new Error(existingError.message || 'Could not check the plan voice grant');
  }
  if (existing?.id) {
    return { granted: false, minutes: 0, reason: 'already_granted' };
  }

  const { data: tenant, error: tenantError } = await supabaseAdmin
    .from('tenants')
    .select('plan_tier')
    .eq('id', tenantId)
    .maybeSingle();
  if (tenantError) {
    throw new Error(tenantError.message || 'Could not read the tenant plan');
  }
  const planTier = tenant?.plan_tier || 'foundation';

  const basePlanPriceIds = await loadBasePlanStripePriceIds(supabaseAdmin, planTier);
  if (!invoiceContainsBasePlanPrice(invoice, basePlanPriceIds)) {
    return { granted: false, minutes: 0, reason: 'no_base_plan_line' };
  }

  const minutes = await loadTierIncludedVoiceMinutes(supabaseAdmin, planTier);
  if (minutes == null) {
    return { granted: false, minutes: 0, reason: 'no_plan_minutes' };
  }

  const periodStart = periodStartUnix != null
    ? new Date(Number(periodStartUnix) * 1000).toISOString()
    : new Date().toISOString();

  try {
    await allocateRollingCredits(tenantId, 'voice_minutes', minutes, undefined, {
      sectorTag,
      billingPeriodStart: periodStart,
    });
  } catch (err: any) {
    if (isUniqueViolation(err)) {
      return { granted: false, minutes: 0, reason: 'already_granted' };
    }
    throw err;
  }
  return { granted: true, minutes, reason: 'granted' };
}

export async function handleStripeBillingEvent(
  event: StripeBillingEvent,
  deps: StripeWebhookDeps,
): Promise<StripeWebhookResult> {
  const eventId = typeof event.id === 'string' ? event.id.trim() : '';
  const claim = eventId
    ? await claimStripeWebhookEvent(deps.supabaseAdmin, eventId, event.type || 'direct_payload')
    : { action: 'process' as const };

  if (claim.action === 'skip') {
    return {
      status: 200,
      body: { success: true, message: 'Stripe webhook event already processed', duplicate: true },
    };
  }
  if (claim.action === 'locked') {
    return {
      status: 500,
      body: { success: false, error: 'Stripe webhook event is still processing', retry: true },
    };
  }
  if (claim.action === 'error') {
    return {
      status: 500,
      body: {
        success: false,
        error: claim.message || 'Could not claim Stripe webhook event',
        retry: true,
      },
    };
  }

  const trackCompletion = eventId && claim.action === 'process';
  let result: StripeWebhookResult;
  try {
    result = await processStripeBillingEventBody(event, deps);
  } catch (err: unknown) {
    if (trackCompletion) {
      await completeStripeWebhookEvent(deps.supabaseAdmin, eventId, false);
    }
    const message = err instanceof Error ? err.message : 'Webhook processing failed';
    return { status: 500, body: { success: false, error: message } };
  }

  if (trackCompletion) {
    const succeeded = result.status >= 200 && result.status < 500;
    await completeStripeWebhookEvent(deps.supabaseAdmin, eventId, succeeded);
  }

  return result;
}

async function processStripeBillingEventBody(
  event: StripeBillingEvent,
  deps: StripeWebhookDeps,
): Promise<StripeWebhookResult> {
  const eventType: string = event.type || 'direct_payload';
  const dataObject = (event.data && event.data.object ? event.data.object : {}) as Record<string, any>;
  const supabaseAdmin = deps.supabaseAdmin;
  const allocateRollingCredits = deps.allocateRollingCredits || allocateRollingCreditsDefault;

  if (eventType === 'invoice.payment_succeeded') {
    const customerId = dataObject.customer;
    const invoiceMetadata = dataObject.subscription_details?.metadata || dataObject.metadata || {};
    await syncAddonStatusAfterInvoice(supabaseAdmin, {
      stripeSubscriptionId: stripeSubscriptionIdFrom(dataObject),
      outcome: 'succeeded',
      tenantId: invoiceMetadata.tenant_id,
      addonCatalogId: invoiceMetadata.addon_catalog_id,
      priceIds: invoicePriceIdsFrom(dataObject),
    });
    if (isBoltOnMetadata(invoiceMetadata)) {
      return { status: 200, body: { success: true, message: 'Bolt-on invoice acknowledged' } };
    }

    if (shouldAcknowledgeNonSubscriptionInvoice(dataObject)) {
      return {
        status: 200,
        body: { success: true, message: 'Non-subscription invoice acknowledged' },
      };
    }

    const billingReason = String(dataObject.billing_reason ?? '');
    const stripeSubId = stripeSubscriptionIdFrom(dataObject);
    const isRenewalInvoice = isSubscriptionRenewalInvoice(dataObject);
    const isSubscriptionInvoice = Boolean(stripeSubId) && (
      isRenewalInvoice
      || billingReason === 'subscription_create'
      || billingReason === 'manual'
    );

    let tenantId = dataObject.subscription_details?.metadata?.tenant_id
      || dataObject.metadata?.tenant_id;

    if (!tenantId && customerId) {
      const { data: tenant } = await supabaseAdmin
        .from('tenants')
        .select('id')
        .eq('stripe_customer_id', customerId)
        .maybeSingle();
      if (tenant) tenantId = tenant.id;
    }

    if (tenantId) {
      const invoiceId = typeof dataObject.id === 'string' ? dataObject.id.trim() : '';
      const settlement = invoiceId
        ? await runFailedPaymentFlow(
          'settlement read failed',
          () => readFailedPaymentSettlement(supabaseAdmin, invoiceId),
          { action: 'ignore' as const },
        )
        : { action: 'ignore' as const };
      if (settlement.action === 'blocked_cancelled') {
        console.error('[failed-payment] written-off invoice was paid', {
          tenantId,
          invoiceId,
          caseId: settlement.row.id,
        });
        try {
          await (deps.onFailedPaymentTransition ?? onFailedPaymentTransition)({
            kind: 'written_off_paid',
            tenantId,
            caseId: settlement.row.id,
            stripeInvoiceId: invoiceId,
            stripeSubscriptionId: stripeSubscriptionIdFrom(dataObject),
            occurredAt: (deps.now ?? new Date()).toISOString(),
            writtenOffInvoiceId: settlement.row.written_off_invoice_id,
          });
        } catch (hookError: unknown) {
          console.error('[failed-payment] written-off payment hook failed', {
            message: hookError instanceof Error ? hookError.message : 'failed',
          });
        }
        return {
          status: 200,
          body: { success: true, message: 'Written-off invoice payment ignored', tenantId },
        };
      }

      if (isSubscriptionInvoice) {
        const nextSubscriptionStatus = subscriptionStatusAfterSuccessfulInvoice(dataObject);
        await supabaseAdmin
          .from('tenants')
          .update({ is_active: true, subscription_status: nextSubscriptionStatus })
          .eq('id', tenantId);
        const reopened = await reopenAccountClosure(supabaseAdmin, tenantId, deps.now ?? new Date());
        if (!reopened.ok) {
          return { status: 500, body: { success: false, error: reopened.message, tenantId } };
        }
      }

      if (isRenewalInvoice) {
        const periodStartUnix = dataObject.lines?.data?.[0]?.period?.start ?? dataObject.period_start;
        const billingPeriodStart = periodStartUnix != null
          ? new Date(Number(periodStartUnix) * 1000).toISOString()
          : new Date().toISOString();

        const { data: activeAddons } = await supabaseAdmin
          .from('tenant_active_addons')
          .select('addon_catalog_id, addon_catalog(category, included_voice_minutes, included_sms, included_messages)')
          .eq('tenant_id', tenantId)
          .eq('is_active', true);

        if (activeAddons) {
          for (const addon of activeAddons) {
            const catalog = (addon as any).addon_catalog;
            if (catalog?.category === 'sms_pack' || catalog?.category === 'voice_pack') continue;

            if (catalog?.included_voice_minutes > 0) {
              await allocateCreditOrSkipDuplicate(
                allocateRollingCredits,
                tenantId,
                'voice_minutes',
                catalog.included_voice_minutes,
                addon.addon_catalog_id,
                invoiceId
                  ? {
                      sectorTag: invoiceAddonGrantSectorTag(invoiceId, addon.addon_catalog_id, 'voice_minutes'),
                      billingPeriodStart,
                    }
                  : undefined,
              );
            }
            if (catalog?.included_sms > 0) {
              await allocateCreditOrSkipDuplicate(
                allocateRollingCredits,
                tenantId,
                'sms_messages',
                catalog.included_sms,
                addon.addon_catalog_id,
                invoiceId
                  ? {
                      sectorTag: invoiceAddonGrantSectorTag(invoiceId, addon.addon_catalog_id, 'sms_messages'),
                      billingPeriodStart,
                    }
                  : undefined,
              );
            }
            if (catalog?.included_messages > 0) {
              await allocateCreditOrSkipDuplicate(
                allocateRollingCredits,
                tenantId,
                'whatsapp_messages',
                catalog.included_messages,
                addon.addon_catalog_id,
                invoiceId
                  ? {
                      sectorTag: invoiceAddonGrantSectorTag(invoiceId, addon.addon_catalog_id, 'whatsapp_messages'),
                      billingPeriodStart,
                    }
                  : undefined,
              );
            }
          }
        }

        await grantPlanVoiceMinutesForRenewal(supabaseAdmin, tenantId, dataObject, allocateRollingCredits);
      }

      if (isSubscriptionInvoice) {
        try {
          await maybeSendServerFirstChargeConversion({
            tenantId,
            invoiceId,
            amountPaidPence: Number(dataObject.amount_paid ?? dataObject.total ?? 0),
            currency: String(dataObject.currency || 'gbp').toUpperCase(),
            billingReason,
          });
        } catch (conversionError: unknown) {
          console.warn('[analytics] server first-charge conversion failed', {
            message: conversionError instanceof Error ? conversionError.message : 'failed',
          });
        }

        if (settlement.action === 'restart' || settlement.action === 'recover') {
          await runFailedPaymentFlow('settlement failed', () => settleFailedPaymentOnInvoicePaid(supabaseAdmin, {
            settlement,
            now: deps.now ?? new Date(),
            stripe: deps.failedPaymentStripe,
            onTransition: deps.onFailedPaymentTransition,
          }), undefined);
        }
      }

      return {
        status: 200,
        body: {
          success: true,
          message: isRenewalInvoice
            ? `Tenant ${tenantId} renewal credits applied`
            : isSubscriptionInvoice
              ? `Tenant ${tenantId} unlocked`
              : `Tenant ${tenantId} invoice acknowledged`,
        },
      };
    }
  }

  if (eventType === 'invoice.payment_failed') {
    const failMetadata = dataObject.subscription_details?.metadata || dataObject.metadata || {};
    await syncAddonStatusAfterInvoice(supabaseAdmin, {
      stripeSubscriptionId: stripeSubscriptionIdFrom(dataObject),
      outcome: 'failed',
      tenantId: failMetadata.tenant_id,
      addonCatalogId: failMetadata.addon_catalog_id,
      priceIds: invoicePriceIdsFrom(dataObject),
    });
    if (isBoltOnMetadata(failMetadata)) {
      return { status: 200, body: { success: true, message: 'Bolt-on invoice failure acknowledged' } };
    }

    const tenantId = dataObject.subscription_details?.metadata?.tenant_id
      || dataObject.metadata?.tenant_id;

    if (tenantId) {
      const invoiceId = typeof dataObject.id === 'string' ? dataObject.id.trim() : '';
      const firstFailedAt = stripeEventCreatedToIso(event.created) ?? (deps.now ?? new Date()).toISOString();
      const failureAt = new Date(firstFailedAt);
      const customer = dataObject.customer;
      const stripeSubscriptionId = stripeSubscriptionIdFrom(dataObject);
      const stripeCustomerId = typeof customer === 'string' ? customer : null;

      const { data: tenantRow } = await supabaseAdmin
        .from('tenants')
        .select('subscription_status, trial_ends_at')
        .eq('id', tenantId)
        .maybeSingle();

      let trialEndFailure = false;
      if (invoiceId) {
        const hasPaidFoundationCycleGrant = await tenantHasPaidFoundationCycleGrant(supabaseAdmin, tenantId);
        trialEndFailure = isTrialEndFoundationPaymentFailure({
          invoice: dataObject,
          tenant: tenantRow ?? {},
          failureAt,
          hasPaidFoundationCycleGrant,
        });
      }

      if (trialEndFailure && invoiceId) {
        const stripe = deps.failedPaymentStripe ?? resolveFailedPaymentStripeClient();
        await runFailedPaymentFlow('trial end close', () => closeFoundationAccountForTrialEndPaymentFailure(
          supabaseAdmin,
          {
            tenantId,
            stripeInvoiceId: invoiceId,
            stripeSubscriptionId,
            stripeCustomerId,
            firstFailedAt,
            now: deps.now ?? failureAt,
            stripe,
            onTransition: deps.onFailedPaymentTransition,
          },
        ), null);
        return {
          status: 200,
          body: { success: true, message: `Tenant ${tenantId} closed after trial-end payment failure` },
        };
      }

      await supabaseAdmin
        .from('tenants')
        .update({ subscription_status: 'past_due' })
        .eq('id', tenantId);
      if (invoiceId) {
        await runFailedPaymentFlow('record failed', () => recordInitialFailedPayment(supabaseAdmin, {
          tenantId,
          stripeInvoiceId: invoiceId,
          stripeSubscriptionId,
          stripeCustomerId,
          firstFailedAt,
        }), null);
      }
      return { status: 200, body: { success: true, message: `Tenant ${tenantId} marked past_due` } };
    }
  }

  if (eventType === 'customer.subscription.created') {
    const metadata = dataObject.metadata || {};
    if (isBoltOnMetadata(metadata)) {
      return { status: 200, body: { success: true, message: 'Bolt-on subscription.created acknowledged' } };
    }

    let tenantId = metadata.tenant_id;
    const stripeCustomerId = typeof dataObject.customer === 'string' ? dataObject.customer : null;
    if (!tenantId && stripeCustomerId) {
      const { data: tenant } = await supabaseAdmin
        .from('tenants')
        .select('id')
        .eq('stripe_customer_id', stripeCustomerId)
        .maybeSingle();
      tenantId = tenant?.id;
    }
    if (!tenantId) {
      return { status: 200, body: { message: 'Ignored subscription.created without tenant' } };
    }

    await setStripeCustomerIdOnTenantIfEmpty(supabaseAdmin, tenantId, stripeCustomerId);
    const mapped = mapStripeFoundationSubscriptionToTenant(dataObject.status, dataObject.trial_end);
    let planTier = (metadata.plan_tier || metadata.tier || 'base_tier').toString().toLowerCase();
    const validTiers = ['base_tier', 'foundation', 'basic', 'starter', 'premium', 'ultimate', 'trial'];
    if (!validTiers.includes(planTier)) {
      planTier = 'base_tier';
    }

    const updatePayload: Record<string, unknown> = {
      plan_tier: planTier,
      is_active: mapped.activateTenant,
      subscription_status: mapped.subscription_status,
    };
    if (mapped.trial_ends_at) {
      updatePayload.trial_ends_at = mapped.trial_ends_at;
    }

    const { error: updateError } = await supabaseAdmin
      .from('tenants')
      .update(updatePayload)
      .eq('id', tenantId);
    if (updateError) {
      return { status: 500, body: { error: 'Database update failed' } };
    }

    if (mapped.activateTenant) {
      const reopened = await reopenAccountClosure(supabaseAdmin, tenantId, deps.now ?? new Date());
      if (!reopened.ok) {
        return { status: 500, body: { success: false, error: reopened.message, tenant_id: tenantId } };
      }
    }

    return {
      status: 200,
      body: {
        success: true,
        message: `Tenant ${tenantId} updated from subscription.created`,
        tenant_id: tenantId,
        subscription_status: mapped.subscription_status,
        trial_ends_at: mapped.trial_ends_at,
      },
    };
  }

  if (eventType === 'customer.subscription.updated') {
    const metadata = dataObject.metadata || {};
    const tenantId = metadata.tenant_id;
    const items = dataObject.items?.data || [];

    if (tenantId && isBoltOnMetadata(metadata) && metadata.addon_catalog_id) {
      const status = String(dataObject.status || '').toLowerCase();
      if (status !== 'active' && status !== 'trialing') {
        return {
          status: 200,
          body: { success: true, message: `Bolt-on subscription update ignored (status ${status || 'unknown'})` },
        };
      }
      const firstItem = items[0];
      const activated = await activateBoltOnByCatalogId({
        supabaseAdmin,
        tenantId,
        addonCatalogId: metadata.addon_catalog_id,
        metadata,
        subscriptionItemId: firstItem?.id || null,
        stripeSubscriptionId: dataObject.id || stripeSubscriptionIdFrom(dataObject),
        stripeSubscriptionStatus: dataObject.status || status,
        stripeUnitAmount: firstItem?.price?.unit_amount ?? null,
        allocateRollingCredits,
      });
      if (activated.retry) {
        return { status: 500, body: { success: false, error: activated.error || 'Bolt-on fulfilment failed' } };
      }
      if (activated.ok) {
        const synced = await syncBoltOnPendingCancellation(supabaseAdmin, dataObject, {
          eventCreatedAt: event.created ?? null,
        });
        if (!synced.ok) {
          return { status: 500, body: { success: false, error: synced.error } };
        }
        return { status: 200, body: { success: true, message: 'Add-ons synced' } };
      }
    }

    if (tenantId && items.length > 0 && !isBoltOnMetadata(metadata)) {
      const lineItemsResult = await processAddonLineItems(supabaseAdmin, tenantId, items, 'activate', allocateRollingCredits, {
        stripeSubscriptionStatus: dataObject.status,
        stripeSubscriptionId: dataObject.id || stripeSubscriptionIdFrom(dataObject),
      });
      if (lineItemsResult.retry) {
        return { status: 500, body: { success: false, error: lineItemsResult.error || 'Bolt-on fulfilment failed' } };
      }
      const synced = await syncBoltOnPendingCancellation(supabaseAdmin, dataObject, {
        eventCreatedAt: event.created ?? null,
      });
      if (!synced.ok) {
        return { status: 500, body: { success: false, error: synced.error } };
      }
      return { status: 200, body: { success: true, message: 'Add-ons synced' } };
    }
  }

  if (eventType === 'customer.subscription.deleted') {
    const metadata = dataObject.metadata || {};
    const tenantId = metadata.tenant_id;
    const addonCatalogId = metadata.addon_catalog_id;

    if (tenantId) {
      if (isBoltOnMetadata(metadata) && addonCatalogId) {
        await deactivateAddonsForCancelledSubscription(supabaseAdmin, {
          tenantId,
          addonCatalogId,
          stripeSubscriptionId: dataObject.id || stripeSubscriptionIdFrom(dataObject),
        });

        await syncChannelFlags(supabaseAdmin, tenantId);

        await supabaseAdmin.from('addon_audit_log').insert({
          tenant_id: tenantId,
          addon_catalog_id: addonCatalogId,
          action: 'addon_deactivated',
          old_value: { stripe_subscription_id: dataObject.id },
          summary: `Deactivated add-on ${addonCatalogId} due to Stripe subscription cancellation.`,
        });

        return { status: 200, body: { success: true, message: `Add-on ${addonCatalogId} cancelled` } };
      }

      await deactivateAddonsForCancelledSubscription(supabaseAdmin, { tenantId });

      await supabaseAdmin
        .from('tenants')
        .update({
          is_active: false,
          subscription_status: 'cancelled',
          has_landline: false,
          has_mobile: false,
          has_whatsapp: false,
        })
        .eq('id', tenantId);

      const closedAt = typeof event.created === 'number'
        ? new Date(event.created * 1000).toISOString()
        : (deps.now ?? new Date()).toISOString();
      const subscriptionId = String(dataObject.id || stripeSubscriptionIdFrom(dataObject) || tenantId);
      const opened = await openAccountClosure(supabaseAdmin, {
        tenantId,
        reason: 'plan_cancelled',
        closedAt,
        sourceKey: planClosureSourceKey(
          subscriptionId,
          typeof event.id === 'string' ? event.id : '',
          closedAt,
        ),
      });
      if (!opened.ok) {
        return { status: 500, body: { success: false, error: opened.message } };
      }

      return { status: 200, body: { success: true, message: `Tenant ${tenantId} subscription cancelled` } };
    }
  }

  if (eventType === 'checkout.session.completed' || eventType === 'direct_payload') {
    const email = (
      dataObject.customer_details?.email ||
      dataObject.customer_email ||
      dataObject.email ||
      dataObject.metadata?.email ||
      ''
    ).toString().trim().toLowerCase();

    let planTier = (dataObject.metadata?.plan_tier || dataObject.metadata?.tier || 'base_tier').toString().toLowerCase();
    const validTiers = ['base_tier', 'foundation', 'basic', 'starter', 'premium', 'ultimate', 'trial'];
    if (!validTiers.includes(planTier)) {
      planTier = 'base_tier';
    }

    const tenantIdInput = dataObject.metadata?.tenant_id || dataObject.client_reference_id;

    if (!email && !tenantIdInput) {
      return { status: 200, body: { message: 'Ignored payload without email or tenant_id' } };
    }

    let targetTenantId = tenantIdInput;

    if (!targetTenantId && email) {
      const { data: { users } } = await supabaseAdmin.auth.admin.listUsers();
      const existingUser = users.find((u: any) => u.email?.toLowerCase() === email);

      if (existingUser) {
        const { data: profile } = await supabaseAdmin
          .from('profiles')
          .select('tenant_id')
          .eq('id', existingUser.id)
          .maybeSingle();

        if (profile?.tenant_id) {
          targetTenantId = profile.tenant_id;
        }
      } else {
        const tempPassword = Math.random().toString(36).slice(-10) + 'A1!';
        const companyName = dataObject.metadata?.company_name || 'My Business';
        const { data: newUser, error: createErr } = await supabaseAdmin.auth.admin.createUser({
          email,
          password: tempPassword,
          email_confirm: true,
          user_metadata: { company_name: companyName },
        });

        if (createErr) {
          return { status: 500, body: { error: createErr.message } };
        }

        if (newUser.user) {
          const { data: profile } = await supabaseAdmin
            .from('profiles')
            .select('tenant_id')
            .eq('id', newUser.user.id)
            .maybeSingle();

          if (profile?.tenant_id) {
            targetTenantId = profile.tenant_id;
          }
        }
      }
    }

    if (!targetTenantId) {
      return { status: 400, body: { error: 'Target tenant could not be resolved' } };
    }

    const stripeCustomerId = dataObject.customer;
    const sessionMetadata = dataObject.metadata || {};

    if (isBoltOnMetadata(sessionMetadata)) {
      const addonCatalogId = sessionMetadata.addon_catalog_id;
      await setStripeCustomerIdOnTenantIfEmpty(supabaseAdmin, targetTenantId, stripeCustomerId);

      if (!addonCatalogId) {
        console.error('[Stripe Webhook] Bolt-on checkout is missing addon_catalog_id; leaving plan_tier and minutes unchanged');
        return {
          status: 200,
          body: {
            success: false,
            error: 'Bolt-on checkout is missing addon_catalog_id',
            tenant_id: targetTenantId,
          },
        };
      }

      const activated = await activateBoltOnByCatalogId({
        supabaseAdmin,
        tenantId: targetTenantId,
        addonCatalogId,
        metadata: sessionMetadata,
        stripeSubscriptionId: stripeSubscriptionIdFrom(dataObject),
        stripeSubscriptionStatus: 'active',
        stripeSessionId: dataObject.id,
        allocateRollingCredits,
      });

      if (activated.retry) {
        return {
          status: 500,
          body: {
            success: false,
            error: activated.error || 'Failed to record one-off pack grant',
            tenant_id: targetTenantId,
          },
        };
      }

      if (!activated.ok) {
        console.error(`[Stripe Webhook] Bolt-on catalogue row missing for ${addonCatalogId}; leaving plan_tier and minutes unchanged`);
        return {
          status: 200,
          body: {
            success: false,
            error: `Bolt-on catalogue row missing for ${addonCatalogId}`,
            tenant_id: targetTenantId,
          },
        };
      }

      return {
        status: 200,
        body: {
          success: true,
          message: `Add-on ${activated.addonId} processed for tenant ${targetTenantId}`,
          tenant_id: targetTenantId,
        },
      };
    }

    await setStripeCustomerIdOnTenantIfEmpty(supabaseAdmin, targetTenantId, stripeCustomerId);

    const retrieve =
      deps.stripe?.subscriptions?.retrieve?.bind(deps.stripe.subscriptions);
    const subscriptionStatus = await resolveFoundationCheckoutTenantStatus(dataObject, retrieve);
    const updatePayload: Record<string, unknown> = {
      plan_tier: planTier,
      is_active: subscriptionStatus.activateTenant,
      subscription_status: subscriptionStatus.subscription_status,
    };
    if (subscriptionStatus.trial_ends_at) {
      updatePayload.trial_ends_at = subscriptionStatus.trial_ends_at;
    }

    const { error: updateError } = await supabaseAdmin
      .from('tenants')
      .update(updatePayload)
      .eq('id', targetTenantId);

    if (updateError) {
      return { status: 500, body: { error: 'Database update failed' } };
    }

    if (subscriptionStatus.activateTenant) {
      const reopened = await reopenAccountClosure(supabaseAdmin, targetTenantId, deps.now ?? new Date());
      if (!reopened.ok) {
        return { status: 500, body: { success: false, error: reopened.message, tenant_id: targetTenantId } };
      }
    }

    if (subscriptionStatus.activateTenant && dataObject.line_items?.data) {
      const addonStripeStatus =
        subscriptionStatus.subscription_status === 'trialing'
          ? 'trialing'
          : subscriptionStatus.subscription_status === 'active'
            ? 'active'
            : subscriptionStatus.stripeStatus || subscriptionStatus.subscription_status;
      const lineItemsResult = await processAddonLineItems(
        supabaseAdmin,
        targetTenantId,
        dataObject.line_items.data,
        'activate',
        allocateRollingCredits,
        {
          stripeSubscriptionStatus: addonStripeStatus,
          stripeSubscriptionId: stripeSubscriptionIdFrom(dataObject),
        },
      );
      if (lineItemsResult.retry) {
        return {
          status: 500,
          body: {
            success: false,
            error: lineItemsResult.error || 'Bolt-on fulfilment failed',
            tenant_id: targetTenantId,
          },
        };
      }
    }

    const selectedAddonsStr = dataObject.metadata?.selected_addons;
    if (selectedAddonsStr && targetTenantId) {
      const addonIds = selectedAddonsStr.split(',').map((s: string) => s.trim()).filter(Boolean);
      const sessionMetadata =
        dataObject.metadata && typeof dataObject.metadata === 'object'
          ? (dataObject.metadata as Record<string, string>)
          : {};
      for (const addonId of addonIds) {
        const { data: catalogAddon } = await supabaseAdmin
          .from('addon_catalog')
          .select('id, category, monthly_price_pence, max_price_pence, price_step_pence, included_voice_minutes, max_voice_minutes, included_sms, max_sms, is_sliding')
          .eq('id', addonId)
          .maybeSingle();
        const activationMetadata = catalogAddon
          ? signupActivationMetadataFromCheckoutSession(catalogAddon, sessionMetadata)
          : {};
        const activated = await activateBoltOnByCatalogId({
          supabaseAdmin,
          tenantId: targetTenantId,
          addonCatalogId: addonId,
          metadata: activationMetadata,
          allocateRollingCredits,
        });
        if (activated.retry) {
          return {
            status: 500,
            body: {
              success: false,
              error: activated.error || 'Bolt-on fulfilment failed',
              tenant_id: targetTenantId,
            },
          };
        }
      }
    }

    const checkoutSessionId = typeof dataObject.id === 'string' ? dataObject.id.trim() : '';
    let planVoiceMinutes: number;
    try {
      const loadedMinutes = await loadTierIncludedVoiceMinutes(supabaseAdmin, planTier);
      planVoiceMinutes = loadedMinutes ?? 0;
    } catch (voiceGrantErr: unknown) {
      const message = voiceGrantErr instanceof Error ? voiceGrantErr.message : 'Could not read the plan voice allowance';
      return {
        status: 500,
        body: {
          success: false,
          error: message,
          tenant_id: targetTenantId,
        },
      };
    }
    if (planVoiceMinutes > 0) {
      await allocateCreditOrSkipDuplicate(
        allocateRollingCredits,
        targetTenantId,
        'voice_minutes',
        planVoiceMinutes,
        undefined,
        checkoutSessionId ? { sectorTag: planVoiceCheckoutSectorTag(checkoutSessionId) } : undefined,
      );
    }

    return {
      status: 200,
      body: {
        success: true,
        message: `Tenant ${targetTenantId} activated on ${planTier} via Stripe`,
        tenant_id: targetTenantId,
        plan_tier: planTier,
      },
    };
  }

  return { status: 200, body: { message: `Event ${eventType} acknowledged` } };
}
