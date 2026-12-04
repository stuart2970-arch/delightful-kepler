import Stripe from 'stripe';

export type StripeWebhookParseResult =
  | { ok: true; event: Stripe.Event }
  | { ok: false; error: string };

/** Stripe's default replay window. Older signatures are rejected. */
export const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300;

/**
 * Unsigned JSON is accepted only in automated tests. Every other environment
 * fails closed when STRIPE_WEBHOOK_SECRET is missing, including local dev
 * with APP_ENV unset.
 */
export function unsignedStripeEventsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'test' || env.PLAYWRIGHT_TEST === 'true';
}

/**
 * Verify stripe-signature with STRIPE_WEBHOOK_SECRET over the raw body.
 */
export function parseStripeWebhookEvent(
  payload: string,
  signature: string | null,
  env: NodeJS.ProcessEnv = process.env,
): StripeWebhookParseResult {
  const secret = (env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    if (!unsignedStripeEventsAllowed(env)) {
      return { ok: false, error: 'Stripe webhook secret is not configured' };
    }
    try {
      const parsed = JSON.parse(payload) as Stripe.Event;
      if (!parsed || typeof parsed !== 'object') {
        return { ok: false, error: 'Invalid Stripe webhook payload' };
      }
      return { ok: true, event: parsed };
    } catch {
      return { ok: false, error: 'Invalid Stripe webhook payload' };
    }
  }

  if (!signature) {
    return { ok: false, error: 'Missing Stripe signature' };
  }

  try {
    const event = Stripe.webhooks.constructEvent(
      payload,
      signature,
      secret,
      STRIPE_WEBHOOK_TOLERANCE_SECONDS,
    );
    return { ok: true, event };
  } catch {
    return { ok: false, error: 'Invalid Stripe signature' };
  }
}
