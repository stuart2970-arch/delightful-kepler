/** Plan keys the checkout route may turn into a server-side Foundation price. */
export const CHECKOUT_PLAN_KEYS = new Set(['foundation', 'basic', 'base_tier'])

export function isCheckoutPlanKey(value: unknown): boolean {
  return typeof value === 'string' && CHECKOUT_PLAN_KEYS.has(value.trim())
}

type PriceRow = { stripe_price_id?: string | null }

/**
 * Stripe Price ids stored on subscription_tiers and addon_catalog.
 * Client-supplied price ids outside this set are rejected.
 */
export async function loadAllowlistedStripePriceIds(supabase: {
  from: (table: string) => {
    select: (columns: string) => PromiseLike<{ data: PriceRow[] | null; error: { message?: string } | null }>
  }
}): Promise<Set<string>> {
  const ids = new Set<string>()
  const tiers = await supabase.from('subscription_tiers').select('stripe_price_id')
  if (tiers.error) {
    throw new Error('pricing_unavailable')
  }
  const addons = await supabase.from('addon_catalog').select('stripe_price_id')
  if (addons.error) {
    throw new Error('pricing_unavailable')
  }
  for (const row of [...(tiers.data || []), ...(addons.data || [])]) {
    const priceId = typeof row?.stripe_price_id === 'string' ? row.stripe_price_id.trim() : ''
    if (priceId) ids.add(priceId)
  }
  return ids
}

export function clientStripePriceIds(input: {
  priceId?: unknown
  addonPriceIds?: unknown
}): string[] {
  const ids: string[] = []
  const priceId = typeof input.priceId === 'string' ? input.priceId.trim() : ''
  if (priceId && !CHECKOUT_PLAN_KEYS.has(priceId)) {
    ids.push(priceId)
  }
  if (Array.isArray(input.addonPriceIds)) {
    for (const id of input.addonPriceIds) {
      if (typeof id === 'string' && id.trim()) ids.push(id.trim())
    }
  }
  return ids
}
