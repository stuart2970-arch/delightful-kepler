/**
 * Stripe Embedded Checkout session helpers (in-app iframe checkout).
 */

import Stripe from 'stripe'
import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'
import { resolvePlanCheckoutUrls } from '@/lib/billing/checkout-return-url'
import { publicAppPath, safePublicReturnUrl } from '@/lib/env/public-app-url'

export function checkoutAfterSuccessPath(
  returnUrl?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (typeof returnUrl === 'string' && isSafeRelativeAppPath(returnUrl.trim())) {
    return returnUrl.trim()
  }
  const { successUrl } = resolvePlanCheckoutUrls(returnUrl, env, {
    confirmedUrl: publicAppPath('/payment-confirmed', env),
    registerUrl: publicAppPath('/register', env),
  })
  if (isSafeRelativeAppPath(successUrl)) return successUrl
  try {
    const parsed = new URL(successUrl)
    const sfPath = parsed.searchParams.get('sf_path')
    if (sfPath && isSafeRelativeAppPath(sfPath)) return sfPath
    const path = parsed.pathname
    if (isSafeRelativeAppPath(path)) return path
  } catch {
    // fall through
  }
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

export function embeddedCheckoutReturnPath(
  afterSuccessPath?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const base = publicAppPath('/billing/return', env)
  const params = new URLSearchParams()
  params.set('session_id', '{CHECKOUT_SESSION_ID}')
  if (typeof afterSuccessPath === 'string' && afterSuccessPath.trim()) {
    const rawAfter = afterSuccessPath.trim()
    if (isSafeRelativeAppPath(rawAfter)) {
      params.set('after', rawAfter)
    } else {
      const safe = safePublicReturnUrl(rawAfter, '', env)
      if (safe && isSafeRelativeAppPath(safe)) {
        params.set('after', safe)
      } else {
        try {
          const parsed = new URL(safe)
          const sfPath = parsed.searchParams.get('sf_path')
          if (sfPath && isSafeRelativeAppPath(sfPath)) {
            params.set('after', sfPath)
          } else {
            const path = parsed.pathname
            if (isSafeRelativeAppPath(path)) {
              params.set('after', path)
            }
          }
        } catch {
          // omit unsafe after path
        }
      }
    }
  }
  const qs = params.toString()
  return qs ? `${base}?${qs}` : base
}

/**
 * Stripe return_url for ui_mode embedded. Preserves {CHECKOUT_SESSION_ID} literal.
 */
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