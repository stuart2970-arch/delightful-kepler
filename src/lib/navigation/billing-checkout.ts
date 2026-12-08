'use client';

import { dashboardFetch } from '../auth/dashboard-auth-headers';
import { embeddedReturnUrl } from '../env/embed-context';
import { DASHBOARD_SESSION_EXPIRED_MESSAGE } from '../auth/dashboard-session-expired';
import { billingCheckoutResponseToNav } from './embedded-checkout-nav';

export type BillingCheckoutOpenResult =
  | { ok: true }
  | { ok: false; error: string; checkoutUrl?: string; sessionExpired?: boolean };

export async function postBillingCheckout(body: Record<string, unknown>): Promise<Response> {
  return dashboardFetch('/api/billing/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function dashboardReturnUrl(pathWithQuery: string): string {
  return embeddedReturnUrl(pathWithQuery);
}

export async function openBillingCheckoutFromApi(
  body: Record<string, unknown>,
): Promise<BillingCheckoutOpenResult> {
  const response = await postBillingCheckout(body);
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    return {
      ok: false,
      error: DASHBOARD_SESSION_EXPIRED_MESSAGE,
      sessionExpired: true,
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      error: typeof data.error === 'string' && data.error ? data.error : 'Checkout failed. Please try again.',
    };
  }
  const nav = billingCheckoutResponseToNav(data as Record<string, unknown>);
  if ('navigated' in nav && nav.navigated) {
    return { ok: true };
  }
  if (!nav.ok && nav.checkoutUrl) {
    return {
      ok: false,
      error: nav.error,
      checkoutUrl: nav.checkoutUrl,
    };
  }
  return {
    ok: false,
    error: nav.ok ? 'No checkout session received.' : nav.error,
  };
}