/**
 * STYL-421 / STYL-439: Unpaid email sign-ups must complete Foundation checkout
 * (14-day card-up-front trial) before using the dashboard.
 */

import { BILLING_CHECKOUT_PAGE_PATH, isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'
import { appendSignupAddonPriceSearchParams } from '@/lib/billing/signup-addon-tier-params'

export const PENDING_FOUNDATION_CHECKOUT_STATUSES = new Set([
  'incomplete',
  'pending_checkout',
  'unpaid',
])

/** Foundation free-trial length in days; bolt-ons are not sold at signup when this is greater than zero. */
export function foundationSignupTrialDays(): number {
  const raw = (process.env.NEXT_PUBLIC_FOUNDATION_TRIAL_DAYS ?? '14').trim()
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed < 0) return 14
  return parsed
}

export function signupAllowsBoltOnsAtCheckout(): boolean {
  return foundationSignupTrialDays() === 0
}

/** Stripe Checkout trial length, or undefined when the tenant is charged today. */
export function foundationCheckoutTrialPeriodDays(): number | undefined {
  const days = foundationSignupTrialDays()
  if (days <= 0) return undefined
  return days
}

type MutableCheckoutTrialParams = {
  payment_method_collection?: string
  payment_method_options?: {
    card?: { request_three_d_secure?: string }
  }
  subscription_data?: {
    trial_period_days?: number
    metadata?: Record<string, string>
  }
}

/**
 * Collect a card up front (3D Secure when Stripe requires it) and attach a
 * Foundation trial so Checkout does not charge at sign-up.
 */
export function applyFoundationCheckoutTrial<T>(params: T): T {
  const checkout = params as T & MutableCheckoutTrialParams
  checkout.payment_method_collection = 'always'
  checkout.payment_method_options = {
    ...(checkout.payment_method_options || {}),
    card: {
      ...(checkout.payment_method_options?.card || {}),
      request_three_d_secure: 'automatic',
    },
  }
  const trialDays = foundationCheckoutTrialPeriodDays()
  if (trialDays) {
    checkout.subscription_data = {
      ...(checkout.subscription_data || {}),
      trial_period_days: trialDays,
    }
  }
  return params
}

export function buildGoogleSignupCheckoutCallbackPath(options?: {
  plan?: string | null
  addons?: string | string[] | null
  addonPrices?: Record<string, number | undefined | null>
}): string {
  const addons = signupAllowsBoltOnsAtCheckout() ? options?.addons : undefined
  const checkoutNext = buildSignupCheckoutPath({
    plan: options?.plan || 'foundation',
    addons,
    addonPrices: options?.addonPrices,
    returnUrl: '/payment-confirmed',
  })
  return `/auth/callback?next=${encodeURIComponent(checkoutNext)}`
}

export type SignupCheckoutGateInput = {
  role?: string | null
  is_super_admin?: boolean | null
  is_active?: boolean | null
  subscription_status?: string | null
}

export function normalizeSubscriptionStatus(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase()
}

/** Owners/admins without a paid Foundation subscription must finish checkout (or trial setup). */
const FOUNDATION_PLAN_ALIASES = new Set([
  'foundation',
  'basic',
  'base_tier',
])

/** True when a relative app path targets embedded Foundation signup checkout (not bolt-on-only). */
export function isFoundationBillingCheckoutPath(path: string | null | undefined): boolean {
  if (!isSafeRelativeAppPath(path)) return false
  const [pathname, query = ''] = path.split('?')
  if (pathname !== BILLING_CHECKOUT_PAGE_PATH) return false
  const params = new URLSearchParams(query)
  if (params.get('addonCatalogId')) return false
  // After POST /api/billing/checkout, the client navigates with only session_id while the
  // client_secret lives in sessionStorage — not Foundation signup checkout.
  if (params.get('session_id')) return false
  const plan = (params.get('plan') || params.get('tier') || 'foundation').trim().toLowerCase()
  return FOUNDATION_PLAN_ALIASES.has(plan)
}

export function isFoundationPlanCheckoutRequest(input: {
  plan?: string | null
  planTier?: string | null
  tier?: string | null
  priceId?: string | null
  addonCatalogId?: string | null
}): boolean {
  if (input.addonCatalogId) return false
  const candidates = [input.plan, input.planTier, input.tier, input.priceId].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  )
  if (candidates.length === 0) return false
  return candidates.some((raw) => FOUNDATION_PLAN_ALIASES.has(raw.trim().toLowerCase()))
}

export function tenantRequiresFoundationCheckout(input: SignupCheckoutGateInput): boolean {
  if (input.is_super_admin === true) return false
  const role = (input.role || '').trim().toLowerCase()
  if (role === 'member') return false

  const status = normalizeSubscriptionStatus(input.subscription_status)
  if (status === 'comped' || status === 'paused') return false
  if (status === 'active' || status === 'trialing' || status === 'past_due') {
    return false
  }
  if (PENDING_FOUNDATION_CHECKOUT_STATUSES.has(status)) return true
  if (input.is_active === false) return true
  return false
}

export function buildSignupCheckoutPath(options?: {
  plan?: string | null
  addons?: string | string[] | null
  addonPrices?: Record<string, number | undefined | null>
  returnUrl?: string | null
}): string {
  const plan = (options?.plan || 'foundation').trim() || 'foundation'
  const params = new URLSearchParams({ plan })
  const addons = options?.addons
  if (Array.isArray(addons) && addons.length > 0) {
    params.set('addons', addons.join(','))
  } else if (typeof addons === 'string' && addons.trim()) {
    params.set('addons', addons.trim())
  }
  if (options?.addonPrices) {
    appendSignupAddonPriceSearchParams(params, options.addonPrices)
  }
  const returnUrl = options?.returnUrl
  if (typeof returnUrl === 'string' && returnUrl.trim()) {
    params.set('return_url', returnUrl.trim())
  }
  return `${BILLING_CHECKOUT_PAGE_PATH}?${params.toString()}`
}

export function resolvePostSignupCheckoutNext(metadata: Record<string, unknown> | null | undefined): string {
  const plan =
    (typeof metadata?.selected_plan === 'string' && metadata.selected_plan.trim()) || 'foundation'
  const promo = typeof metadata?.promo_applied === 'string' ? metadata.promo_applied : ''
  const addonsRaw = metadata?.selected_addons
  let addons: string | undefined
  if (
    signupAllowsBoltOnsAtCheckout() &&
    typeof addonsRaw === 'string' &&
    addonsRaw.trim()
  ) {
    addons = addonsRaw.trim()
  }
  const addonPricesRaw = metadata?.selected_addon_prices
  let addonPrices: Record<string, number> | undefined
  if (
    signupAllowsBoltOnsAtCheckout() &&
    addonPricesRaw &&
    typeof addonPricesRaw === 'object' &&
    !Array.isArray(addonPricesRaw)
  ) {
    addonPrices = {}
    for (const [key, value] of Object.entries(addonPricesRaw as Record<string, unknown>)) {
      const num = Number(value)
      if (key && Number.isFinite(num)) addonPrices[key] = Math.round(num)
    }
  }
  void promo
  return buildSignupCheckoutPath({ plan, addons, addonPrices, returnUrl: '/payment-confirmed' })
}