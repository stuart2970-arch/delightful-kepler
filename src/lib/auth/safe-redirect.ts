/**
 * Same-origin relative paths only. Rejects protocol-relative URLs, backslash
 * tricks, and encoded redirects that decode to an off-site target.
 */
export function isSafeRelativeAppPath(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw.startsWith('/') || raw.startsWith('//')) return false
  if (raw.includes('\\') || raw.includes('://') || /[\u0000\r\n]/.test(raw)) return false
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return false
  }
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return false
  if (decoded.includes('\\') || decoded.includes('://') || /[\u0000\r\n]/.test(decoded)) return false
  return true
}

export const BILLING_CHECKOUT_PAGE_PATH = '/billing/checkout'

const CHECKOUT_CONTINUE_DROPPED = new Set([
  'tenant_id',
  'tenantId',
  'customerEmail',
  'email',
  'priceId',
  'price',
  'amount',
  'addonPriceIds',
])

/**
 * Path to resume after sign-in. Drops tenant ids, emails, and client prices
 * so they cannot ride along in the login `next` parameter.
 */
export function checkoutContinuePath(requestUrl: string): string {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return BILLING_CHECKOUT_PAGE_PATH
  }
  const params = new URLSearchParams()
  url.searchParams.forEach((value, key) => {
    if (CHECKOUT_CONTINUE_DROPPED.has(key)) return
    if (key === 'return_url' || key === 'returnUrl') {
      if (!isSafeRelativeAppPath(value)) return
    }
    params.append(key, value)
  })
  const qs = params.toString()
  const path = `${BILLING_CHECKOUT_PAGE_PATH}${qs ? `?${qs}` : ''}`
  return isSafeRelativeAppPath(path) ? path : BILLING_CHECKOUT_PAGE_PATH
}
