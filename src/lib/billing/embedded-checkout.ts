/**
 * Stripe Embedded Checkout session helpers (in-app iframe checkout).
 */

import Stripe from 'stripe'
import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'
import { resolvePlanCheckoutUrls } from '@/lib/billing/checkout-return-url'
import { publicAppPath, safePublicReturnUrl } from '@/lib/env/public-app-url'

const BILLING_RETURN_PATH = '/billing/return'

function relativePathWithSearch(value: string): string | null {
  try {
    const parsed = new URL(value)
    const sfPath = parsed.searchParams.get('sf_path')
    if (sfPath && isSafeRelativeAppPath(sfPath)) return sfPath
    const relative = `${parsed.pathname}${parsed.search}`
    if (isSafeRelativeAppPath(relative)) return relative
    if (isSafeRelativeAppPath(parsed.pathname)) return parsed.pathname
  } catch {
    try {
      const parsed = new URL(value, 'http://local')
      const relative = `${parsed.pathname}${parsed.search}`
      if (isSafeRelativeAppPath(relative)) return relative
      if (isSafeRelativeAppPath(parsed.pathname)) return parsed.pathname
    } catch {
      // fall through
    }
  }
  return null
}

export function checkoutAfterSuccessPath(
  returnUrl?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (typeof returnUrl === 'string') {
    const trimmed = returnUrl.trim()
    if (isSafeRelativeAppPath(trimmed)) return trimmed
    const fromAbsolute = relativePathWithSearch(trimmed)
    if (fromAbsolute) return fromAbsolute
  }
  const { successUrl } = resolvePlanCheckoutUrls(returnUrl, env, {
    confirmedUrl: publicAppPath('/payment-confirmed', env),
    registerUrl: publicAppPath('/register', env),
  })
  if (isSafeRelativeAppPath(successUrl)) return successUrl
  const fromSuccess = relativePathWithSearch(successUrl)
  if (fromSuccess) return fromSuccess
  return '/payment-confirmed'
}

export type EmbeddedCheckoutMode = 'payment' | 'subscription'

export type EmbeddedCheckoutApiResponse = {
  clientSecret: string
  sessionId: string
  embedded: true
  returnUrl: string
  mode: EmbeddedCheckoutMode
}

function resolveEmbeddedAfterPath(
  afterSuccessPath: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (typeof afterSuccessPath !== 'string' || !afterSuccessPath.trim()) return null
  const rawAfter = afterSuccessPath.trim()
  if (isSafeRelativeAppPath(rawAfter)) return rawAfter

  const fromAbsolute = relativePathWithSearch(rawAfter)
  if (fromAbsolute) return fromAbsolute

  const safe = safePublicReturnUrl(rawAfter, '', env)
  if (safe && isSafeRelativeAppPath(safe)) return safe
  const fromSafe = relativePathWithSearch(safe)
  return fromSafe
}

export function embeddedCheckoutReturnPath(
  afterSuccessPath?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const after = resolveEmbeddedAfterPath(afterSuccessPath, env)
  // Stripe substitutes only a literal {CHECKOUT_SESSION_ID} — URLSearchParams encodes the braces.
  if (after) {
    return `${BILLING_RETURN_PATH}?session_id={CHECKOUT_SESSION_ID}&after=${encodeURIComponent(after)}`
  }
  return `${BILLING_RETURN_PATH}?session_id={CHECKOUT_SESSION_ID}`
}

/**
 * Stripe return_url for ui_mode embedded. Preserves {CHECKOUT_SESSION_ID} literal.
 */
/** Appends checkout_status=success (and optional session_id) to a same-origin relative path. */
export function appendCheckoutSuccessQuery(
  afterPath: string,
  sessionId?: string | null,
): string {
  if (!isSafeRelativeAppPath(afterPath)) {
    const params = new URLSearchParams()
    if (sessionId) params.set('session_id', sessionId)
    params.set('checkout_status', 'success')
    const qs = params.toString()
    return qs ? `/payment-confirmed?${qs}` : '/payment-confirmed'
  }
  const qIndex = afterPath.indexOf('?')
  const pathname = qIndex >= 0 ? afterPath.slice(0, qIndex) : afterPath
  const search = qIndex >= 0 ? afterPath.slice(qIndex + 1) : ''
  const params = new URLSearchParams(search)
  params.set('checkout_status', 'success')
  // Dashboard sends bolt-on returns without addon_id to payment-confirmed when session_id is set.
  if (sessionId && pathname === '/payment-confirmed') {
    params.set('session_id', sessionId)
  }
  const qs = params.toString()
  return qs ? `${pathname}?${qs}` : pathname
}

export function stripeEmbeddedReturnUrl(
  afterSuccessPath?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const path = embeddedCheckoutReturnPath(afterSuccessPath, env)
  try {
    const origin =
      (env.NEXT_PUBLIC_APP_URL || env.APP_URL || '').trim() ||
      'http://localhost:3000'
    return new URL(path, origin.replace(/\/$/, '') + '/').href
  } catch {
    return path
  }
}

export function applyEmbeddedCheckoutMode(
  params: Stripe.Checkout.SessionCreateParams,
  afterSuccessPath?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): void {
  params.ui_mode = 'embedded'
  params.return_url = stripeEmbeddedReturnUrl(afterSuccessPath, env)
  delete params.success_url
  delete params.cancel_url
}

export function buildEmbeddedCheckoutApiResponse(
  session: Pick<Stripe.Checkout.Session, 'id' | 'client_secret'> & {
    mode?: Stripe.Checkout.Session.Mode
  },
  afterSuccessPath?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): EmbeddedCheckoutApiResponse {
  const clientSecret = session.client_secret || ''
  const mode: EmbeddedCheckoutMode = session.mode === 'payment' ? 'payment' : 'subscription'
  return {
    clientSecret,
    sessionId: session.id,
    embedded: true,
    returnUrl: stripeEmbeddedReturnUrl(afterSuccessPath, env),
    mode,
  }
}

export function mockEmbeddedCheckoutApiResponse(
  sessionId = 'cs_test_mock',
  afterSuccessPath?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  mode: EmbeddedCheckoutMode = 'subscription',
): EmbeddedCheckoutApiResponse & {
  amount_total?: number
  payment_method_collection?: string
  payment_method_options?: unknown
  metadata?: Record<string, string>
  subscription_data?: unknown
  customer_email?: string | null
  invoice_creation?: unknown
  customer_invoice_settings?: unknown
} {
  return {
    ...buildEmbeddedCheckoutApiResponse(
      { id: sessionId, client_secret: `${sessionId}_secret_mock`, mode },
      afterSuccessPath,
      env,
    ),
    clientSecret: `${sessionId}_secret_mock`,
  }
}