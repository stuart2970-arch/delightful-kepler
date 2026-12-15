import type { EmbeddedCheckoutMode } from '@/lib/billing/embedded-checkout'

export function embeddedCheckoutPageHeading(
  mode: EmbeddedCheckoutMode | null | undefined,
): string {
  return mode === 'payment' ? 'Complete your purchase' : 'Complete your subscription'
}

export function embeddedCheckoutDocumentTitle(
  mode: EmbeddedCheckoutMode | null | undefined,
): string {
  return `${embeddedCheckoutPageHeading(mode)} | StyleFlo`
}

export function resolveEmbeddedCheckoutMode(input: {
  mode?: unknown
  addonCatalogId?: unknown
  sessionId?: unknown
}): EmbeddedCheckoutMode {
  if (input.mode === 'payment') return 'payment'
  if (input.mode === 'subscription') return 'subscription'

  const addonId = String(input.addonCatalogId ?? '').toLowerCase()
  if (addonId.includes('voice_pack') || addonId.includes('sms_pack')) {
    return 'payment'
  }

  const sessionId = String(input.sessionId ?? '')
  if (sessionId.includes('_payment')) return 'payment'

  return 'subscription'
}