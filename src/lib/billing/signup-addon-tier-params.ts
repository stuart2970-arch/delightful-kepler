import {
  resolveSlidingCheckoutFromCatalog,
  tierAtStep,
  slidingCatalogReady,
  type SlidingCatalogShape,
} from '@/lib/billing/sliding-addon-tiers'

/** WordPress / marketing signup links: `addon_price_<catalogId>=<monthly pence>`, e.g. addon_price_mobile_addon=1199 */
export const SIGNUP_ADDON_PRICE_QUERY_PREFIX = 'addon_price_'

export function signupAddonPriceQueryKey(catalogId: string): string {
  return `${SIGNUP_ADDON_PRICE_QUERY_PREFIX}${catalogId}`
}

export type ResolvedSignupAddonTier = {
  pricePence: number
  voiceMinutes: number
  sms: number
  stepIndex: number
  /** True when a valid query/body price was supplied and matched the catalogue */
  matchedRequestedPrice: boolean
}

export function parseSignupAddonPriceParamsFromSearchParams(
  params: Pick<URLSearchParams, 'forEach'>,
): Record<string, string> {
  const out: Record<string, string> = {}
  params.forEach((value, key) => {
    if (!key.startsWith(SIGNUP_ADDON_PRICE_QUERY_PREFIX)) return
    const catalogId = key.slice(SIGNUP_ADDON_PRICE_QUERY_PREFIX.length).trim()
    if (!catalogId) return
    out[catalogId] = value
  })
  return out
}

export function parseSignupAddonPricesFromRequestBody(body: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {}

  const nested = body.addonPrices
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    for (const [catalogId, raw] of Object.entries(nested as Record<string, unknown>)) {
      const num = Number(raw)
      if (catalogId && Number.isFinite(num)) out[catalogId] = Math.round(num)
    }
  }

  for (const [key, raw] of Object.entries(body)) {
    if (!key.startsWith(SIGNUP_ADDON_PRICE_QUERY_PREFIX)) continue
    const catalogId = key.slice(SIGNUP_ADDON_PRICE_QUERY_PREFIX.length).trim()
    if (!catalogId) continue
    const num = Number(raw)
    if (Number.isFinite(num)) out[catalogId] = Math.round(num)
  }

  return out
}

/**
 * Resolve checkout tier for signup: invalid or missing client prices fall back to catalogue entry tier.
 */
export function resolveSignupAddonTierForCheckout(
  addon: SlidingCatalogShape,
  requestedPricePence: unknown,
): ResolvedSignupAddonTier {
  const entry = tierAtStep(addon, 0)

  if (!slidingCatalogReady(addon)) {
    return {
      pricePence: addon.monthly_price_pence ?? entry.pricePence,
      voiceMinutes: addon.included_voice_minutes ?? entry.voiceMinutes,
      sms: addon.included_sms ?? entry.sms,
      stepIndex: 0,
      matchedRequestedPrice: false,
    }
  }

  if (
    requestedPricePence === undefined ||
    requestedPricePence === null ||
    requestedPricePence === ''
  ) {
    return {
      pricePence: entry.pricePence,
      voiceMinutes: entry.voiceMinutes,
      sms: entry.sms,
      stepIndex: entry.stepIndex,
      matchedRequestedPrice: false,
    }
  }

  const resolved = resolveSlidingCheckoutFromCatalog(addon, requestedPricePence)
  if (!resolved.ok) {
    return {
      pricePence: entry.pricePence,
      voiceMinutes: entry.voiceMinutes,
      sms: entry.sms,
      stepIndex: entry.stepIndex,
      matchedRequestedPrice: false,
    }
  }

  return {
    pricePence: resolved.pricePence,
    voiceMinutes: resolved.voiceMinutes,
    sms: resolved.sms,
    stepIndex: resolved.stepIndex,
    matchedRequestedPrice: true,
  }
}

export function appendSignupAddonPriceSearchParams(
  params: URLSearchParams,
  pricesByCatalogId: Record<string, number | undefined | null>,
): void {
  for (const [catalogId, pence] of Object.entries(pricesByCatalogId)) {
    if (typeof pence !== 'number' || !Number.isFinite(pence)) continue
    params.set(signupAddonPriceQueryKey(catalogId), String(Math.round(pence)))
  }
}

export function applyResolvedSignupAddonTierToSessionMetadata(
  metadata: Record<string, string>,
  catalogId: string,
  tier: ResolvedSignupAddonTier,
): void {
  metadata[signupAddonPriceQueryKey(catalogId)] = String(tier.pricePence)
  metadata[`signup_addon_voice_minutes_${catalogId}`] = String(tier.voiceMinutes)
  metadata[`signup_addon_sms_${catalogId}`] = String(tier.sms)
}

export function signupActivationMetadataFromCheckoutSession(
  addon: SlidingCatalogShape & { id: string; category?: string | null },
  sessionMetadata: Record<string, string | undefined> | null | undefined,
): Record<string, string> {
  const priceKey = signupAddonPriceQueryKey(addon.id)
  const rawPrice = sessionMetadata?.[priceKey]
  const tier = resolveSignupAddonTierForCheckout(addon, rawPrice)
  let voiceMinutes = tier.voiceMinutes
  if (addon.category === 'mobile' || addon.id === 'mobile_addon') {
    voiceMinutes = 0
  }
  return {
    custom_price_pence: String(tier.pricePence),
    price_pence: String(tier.pricePence),
    custom_voice_minutes: String(voiceMinutes),
    voice_minutes: String(voiceMinutes),
    custom_sms: String(tier.sms),
    sms: String(tier.sms),
    is_sliding: slidingCatalogReady(addon) ? 'true' : 'false',
  }
}