'use client'

import type { EmbeddedCheckoutMode } from '@/lib/billing/embedded-checkout'
import { resolveEmbeddedCheckoutMode } from '@/lib/billing/embedded-checkout-page-copy'
import type { BillingCheckoutOpenResult } from '@/lib/navigation/billing-checkout'

const SESSION_KEY = 'styleflo_embedded_checkout_payload'

export type EmbeddedCheckoutSessionPayload = {
  clientSecret: string
  sessionId: string
  returnUrl?: string
  checkoutMode?: EmbeddedCheckoutMode
}

export function stashEmbeddedCheckoutPayload(payload: EmbeddedCheckoutSessionPayload): void {
  if (typeof window === 'undefined') return
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(payload))
}

export function readEmbeddedCheckoutPayload(): EmbeddedCheckoutSessionPayload | null {
  if (typeof window === 'undefined') return null
  const raw = sessionStorage.getItem(SESSION_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as EmbeddedCheckoutSessionPayload
    if (!parsed?.clientSecret || !parsed?.sessionId) return null
    return parsed
  } catch {
    return null
  }
}

export function clearEmbeddedCheckoutPayload(): void {
  if (typeof window === 'undefined') return
  sessionStorage.removeItem(SESSION_KEY)
}

export function navigateToEmbeddedCheckoutPage(
  payload: EmbeddedCheckoutSessionPayload,
): void {
  stashEmbeddedCheckoutPayload(payload)
  const url = new URL('/billing/checkout', window.location.origin)
  url.searchParams.set('session_id', payload.sessionId)
  window.location.assign(url.pathname + url.search)
}

export function billingCheckoutResponseToNav(
  data: Record<string, unknown>,
): BillingCheckoutOpenResult | { ok: true; navigated: true } {
  const clientSecret =
    typeof data.clientSecret === 'string'
      ? data.clientSecret
      : typeof data.client_secret === 'string'
        ? data.client_secret
        : ''
  const sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
  if (clientSecret && sessionId) {
    const checkoutMode = resolveEmbeddedCheckoutMode({
      mode: data.mode,
      addonCatalogId:
        typeof data.addonCatalogId === 'string'
          ? data.addonCatalogId
          : typeof (data.metadata as Record<string, string> | undefined)?.addon_catalog_id ===
              'string'
            ? (data.metadata as Record<string, string>).addon_catalog_id
            : undefined,
      sessionId,
    })
    navigateToEmbeddedCheckoutPage({
      clientSecret,
      sessionId,
      returnUrl: typeof data.returnUrl === 'string' ? data.returnUrl : undefined,
      checkoutMode,
    })
    return { ok: true, navigated: true }
  }
  const legacyUrl = typeof data.url === 'string' ? data.url : ''
  if (legacyUrl) {
    return {
      ok: false,
      error: 'Pop-up blocked. Continue to secure checkout using the link below.',
      checkoutUrl: legacyUrl,
    }
  }
  return { ok: false, error: 'No checkout session received from payment provider.' }
}