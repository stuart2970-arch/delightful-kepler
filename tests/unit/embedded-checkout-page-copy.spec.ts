import { test, expect } from '@playwright/test'
import {
  embeddedCheckoutDocumentTitle,
  embeddedCheckoutPageHeading,
  resolveEmbeddedCheckoutMode,
} from '../../src/lib/billing/embedded-checkout-page-copy'

test.describe('embedded checkout page copy', () => {
  test('resolves mode from Stripe session mode and catalogue ids', () => {
    expect(resolveEmbeddedCheckoutMode({ mode: 'payment' })).toBe('payment')
    expect(resolveEmbeddedCheckoutMode({ mode: 'subscription' })).toBe('subscription')
    expect(resolveEmbeddedCheckoutMode({ addonCatalogId: 'sms_pack_100' })).toBe('payment')
    expect(resolveEmbeddedCheckoutMode({ addonCatalogId: 'voice_pack_20' })).toBe('payment')
    expect(resolveEmbeddedCheckoutMode({ addonCatalogId: 'landline_addon' })).toBe('subscription')
    expect(resolveEmbeddedCheckoutMode({ sessionId: 'cs_test_mock_payment' })).toBe('payment')
  })

  test('heading and document title follow checkout mode', () => {
    expect(embeddedCheckoutPageHeading('payment')).toBe('Complete your purchase')
    expect(embeddedCheckoutPageHeading('subscription')).toBe('Complete your subscription')
    expect(embeddedCheckoutDocumentTitle('payment')).toBe('Complete your purchase | StyleFlo')
    expect(embeddedCheckoutDocumentTitle('subscription')).toBe(
      'Complete your subscription | StyleFlo',
    )
  })
})