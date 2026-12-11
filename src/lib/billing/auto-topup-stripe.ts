import Stripe from 'stripe';

/** When not `true`, only Stripe test secret keys may charge for auto top-up. */
export const AUTO_TOPUP_LIVE_CHARGES_ENABLED = 'AUTO_TOPUP_LIVE_CHARGES_ENABLED';

export type AutoTopupStripeKeyMode = 'mock' | 'test' | 'live' | 'refuse';

export function autoTopupLiveChargesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env[AUTO_TOPUP_LIVE_CHARGES_ENABLED] || '').trim() !== 'true') return false;
  if ((env.PLAYWRIGHT_TEST || '').trim() === 'true') return false;
  if ((env.CI || '').trim() === 'true') return false;
  return true;
}

export function autoTopupAcceptsStripeKey(
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): AutoTopupStripeKeyMode {
  const trimmed = key.trim();
  const playwright = (env.PLAYWRIGHT_TEST || '').trim() === 'true';
  if (playwright && (trimmed === '' || trimmed === 'sk_test_mock')) return 'mock';
  if (trimmed.startsWith('sk_test_') || trimmed.startsWith('rk_test_')) return 'test';
  if (
    (trimmed.startsWith('sk_live_') || trimmed.startsWith('rk_live_')) &&
    autoTopupLiveChargesEnabled(env)
  ) {
    return 'live';
  }
  return 'refuse';
}

export type AutoTopupChargeInput = {
  amountPence: number;
  customerId: string;
  description: string;
  metadata: Record<string, string>;
  idempotencyKey: string;
};

export type AutoTopupChargeResult =
  | { ok: true; paymentIntentId: string }
  | { ok: false; reason: 'no_saved_card' | 'payment_failed' | 'needs_confirmation'; message: string };

export async function chargeAutoTopupOffSession(input: AutoTopupChargeInput): Promise<AutoTopupChargeResult> {
  const key = (process.env.STRIPE_SECRET_KEY || '').trim();
  const accepted = autoTopupAcceptsStripeKey(key);
  if (accepted === 'mock') {
    return { ok: false, reason: 'no_saved_card', message: 'No saved card on the account.' };
  }
  if (accepted !== 'test' && accepted !== 'live') {
    const liveKey = key.startsWith('sk_live_') || key.startsWith('rk_live_');
    return {
      ok: false,
      reason: 'payment_failed',
      message: liveKey
        ? 'Automatic top-up is not charging live cards in this environment.'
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