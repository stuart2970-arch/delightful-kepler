import { PLAN_VOICE_PREFIX } from '@/lib/billing/credit-grant-keys';
import {
  applyFailedPaymentTransition,
  failedPaymentTransitionKey,
  recordInitialFailedPayment,
  type FailedPaymentCaseRow,
} from '@/lib/billing/failed-payment/machine';
import type { FailedPaymentStripeClient } from '@/lib/billing/failed-payment/stripe-types';
import { FAILED_PAYMENT_DAY_MS } from '@/lib/billing/failed-payment/evaluate';
import type {
  FailedPaymentTransitionHandler,
  FailedPaymentTransitionKind,
} from '@/lib/billing/failed-payment/hook';
import {
  closureMilestones,
  formatClosureDate,
} from '@/lib/account-closure/closure-clock';
import { closurePhoneLabel } from '@/lib/account-closure/release';
import { openAccountClosure } from '@/lib/account-closure/sweep';
import { sendTrialEndPaymentFailedEmail } from '@/lib/email/system/triggers/batch1/trial-end-payment-failed';
import type { SupabaseClient } from '@supabase/supabase-js';

const TRIAL_END_FAILURE_GRACE_MS = 60 * 60 * 1000;
const TRIAL_END_FAILURE_LATE_WINDOW_MS = 14 * FAILED_PAYMENT_DAY_MS;

export type TrialEndFailureInvoice = Record<string, unknown>;

export type TrialEndTenantSnapshot = {
  subscription_status?: string | null;
  trial_ends_at?: string | null;
};

export function invoiceAmountDuePence(invoice: TrialEndFailureInvoice): number {
  const amountDue = Number(invoice.amount_due);
  if (Number.isFinite(amountDue) && amountDue > 0) return amountDue;
  const total = Number(invoice.total);
  if (Number.isFinite(total) && total > 0) return total;
  return 0;
}

/**
 * Trial-end failure is the first paid subscription_cycle invoice after the free trial,
 * before any successful Foundation renewal grant exists in usage_ledger.
 */
export function isTrialEndFoundationPaymentFailure(input: {
  invoice: TrialEndFailureInvoice;
  tenant: TrialEndTenantSnapshot;
  failureAt: Date;
  hasPaidFoundationCycleGrant: boolean;
}): boolean {
  if (input.hasPaidFoundationCycleGrant) return false;

  const billingReason = String(input.invoice.billing_reason ?? '');
  if (billingReason !== 'subscription_cycle') return false;

  if (invoiceAmountDuePence(input.invoice) <= 0) return false;

  const trialEndMs = input.tenant.trial_ends_at ? Date.parse(input.tenant.trial_ends_at) : NaN;
  if (!Number.isFinite(trialEndMs)) return false;

  const failureMs = input.failureAt.getTime();
  if (failureMs < trialEndMs - TRIAL_END_FAILURE_GRACE_MS) return false;
  if (failureMs > trialEndMs + TRIAL_END_FAILURE_LATE_WINDOW_MS) return false;

  const status = String(input.tenant.subscription_status ?? '').trim().toLowerCase();
  if (status === 'trialing' || status === 'past_due') return true;
  if (status === 'active' && failureMs <= trialEndMs + FAILED_PAYMENT_DAY_MS) return true;
  return false;
}

export async function tenantHasPaidFoundationCycleGrant(
  db: SupabaseClient,
  tenantId: string,
): Promise<boolean> {
  const id = tenantId.trim();
  if (!id) return false;
  const { data, error } = await db
    .from('usage_ledger')
    .select('id')
    .eq('tenant_id', id)
    .like('sector_tag', `${PLAN_VOICE_PREFIX}%`)
    .limit(1);
  if (error) throw new Error(error.message || 'Could not read Foundation payment history');
  return Boolean(data?.length);
}

export async function listActiveTenantBoltOnSubscriptionIds(
  db: SupabaseClient,
  tenantId: string,
  excludeSubscriptionId?: string | null,
): Promise<string[]> {
  const exclude = (excludeSubscriptionId || '').trim();
  const { data, error } = await db
    .from('tenant_active_addons')
    .select('stripe_subscription_id')
    .eq('tenant_id', tenantId.trim())
    .eq('is_active', true);
  if (error) throw new Error(error.message || 'Could not read bolt-on subscriptions');
  const ids = new Set<string>();
  for (const row of data || []) {
    const subId = typeof row.stripe_subscription_id === 'string' ? row.stripe_subscription_id.trim() : '';
    if (!subId || subId === exclude) continue;
    ids.add(subId);
  }
  return [...ids];
}

async function loadCaseRow(db: SupabaseClient, invoiceId: string): Promise<FailedPaymentCaseRow | null> {
  const { data, error } = await db
    .from('failed_payment_cases')
    .select('id, tenant_id, stripe_invoice_id, stripe_subscription_id, stripe_customer_id, first_failed_at, paused_at, restarted_at, cancelled_at, written_off_invoice_id, paid_at, status')
    .eq('stripe_invoice_id', invoiceId.trim())
    .maybeSingle();
  if (error) throw new Error(error.message || 'Could not read the failed payment case');
  return (data as FailedPaymentCaseRow | null) ?? null;
}

/**
 * Terms 4.7(e): close on day 15 when the first post-trial charge fails.
 * Reuses written-off cancellation (Stripe cancel + mark uncollectible) and account closure hold.
 */
export async function closeFoundationAccountForTrialEndPaymentFailure(
  db: SupabaseClient,
  input: {
    tenantId: string;
    stripeInvoiceId: string;
    stripeSubscriptionId?: string | null;
    stripeCustomerId?: string | null;
    firstFailedAt: string;
    now: Date;
    stripe: FailedPaymentStripeClient;
    onTransition?: FailedPaymentTransitionHandler;
  },
): Promise<{ caseId: string | null; closureId: string | null }> {
  const invoiceId = input.stripeInvoiceId.trim();
  const tenantId = input.tenantId.trim();
  if (!invoiceId || !tenantId) return { caseId: null, closureId: null };

  await recordInitialFailedPayment(db, {
    tenantId,
    stripeInvoiceId: invoiceId,
    stripeSubscriptionId: input.stripeSubscriptionId,
    stripeCustomerId: input.stripeCustomerId,
    firstFailedAt: input.firstFailedAt,
  });

  let row = await loadCaseRow(db, invoiceId);
  if (!row) return { caseId: null, closureId: null };

  const foundationSub = (row.stripe_subscription_id || input.stripeSubscriptionId || '').trim();
  const boltOnSubs = await listActiveTenantBoltOnSubscriptionIds(db, tenantId, foundationSub);
  for (const subscriptionId of boltOnSubs) {
    await input.stripe.cancelSubscription(subscriptionId);
  }

  if (row.paid_at) {
    return { caseId: row.id, closureId: null };
  }

  for (const kind of ['cancel', 'write_off'] as const) {
    const outcome = await applyFailedPaymentTransition(
      db,
      row,
      kind,
      input.now,
      input.stripe,
      input.onTransition,
    );
    if (outcome === 'locked') {
      throw new Error('Trial-end payment closure is still processing');
    }
    row = (await loadCaseRow(db, invoiceId)) ?? row;
  }

  const closedAt = input.firstFailedAt;
  const opened = await openAccountClosure(db, {
    tenantId,
    reason: 'failed_payment',
    closedAt,
    sourceKey: `failed-payment:${row.id}`,
  });
  if (!opened.ok) {
    throw new Error(opened.message);
  }

  const closureRow = opened.skipped === null ? opened.row : null;
  const closedOn = formatClosureDate(new Date(closedAt));
  const deletionOn = formatClosureDate(closureMilestones(new Date(closedAt)).deletionAt);

  const hasNumber = closureRow?.number_state === 'held' || closureRow?.number_state === 'released';
  await sendTrialEndPaymentFailedEmail({
    tenantId,
    closedOn,
    deletionOn,
    closureId: closureRow?.id ?? row.id,
    hasNumber,
    phoneNumber: closureRow
      ? closurePhoneLabel(closureRow.shadow_number, closureRow.mobile_number)
      : '',
  }).catch((error: unknown) => {
    console.warn('[trial-end-payment] email skipped', {
      tenantId,
      message: error instanceof Error ? error.message : 'email failed',
    });
  });

  return { caseId: row.id, closureId: closureRow?.id ?? null };
}

export function trialEndPaymentFailureTransitionKeys(invoiceId: string): string[] {
  const kinds: FailedPaymentTransitionKind[] = ['cancel', 'write_off'];
  return kinds.map((kind) => failedPaymentTransitionKey(kind, invoiceId));
}