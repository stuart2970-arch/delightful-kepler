import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyEmbeddedCheckoutMode,
  checkoutAfterSuccessPath,
  stripeEmbeddedReturnUrl,
} from '@/lib/billing/embedded-checkout'
import { BILLING_CHECKOUT_PAGE_PATH, checkoutContinuePath } from '@/lib/auth/safe-redirect'
import { buildSignupCheckoutPath } from '@/lib/billing/signup-checkout-gate'

test.describe('Stripe embedded checkout wiring', () => {
  test('signup checkout paths target the in-app billing page', () => {
    expect(buildSignupCheckoutPath({ plan: 'foundation' })).toContain(BILLING_CHECKOUT_PAGE_PATH)
    const continuePath = checkoutContinuePath(
      'http://localhost:3001/api/billing/checkout?plan=foundation&tenant_id=evil',
    )
    expect(continuePath.startsWith(BILLING_CHECKOUT_PAGE_PATH)).toBe(true)
    expect(continuePath).not.toContain('tenant_id')
  })

  test('embedded session uses ui_mode and return_url without hosted success_url', () => {
    const params: Record<string, unknown> = {
      mode: 'subscription',
      success_url: 'https://example.com/success',
      cancel_url: 'https://example.com/cancel',
    }
    applyEmbeddedCheckoutMode(params as any, '/payment-confirmed', {
      NEXT_PUBLIC_APP_URL: 'https://staging.styleflo.ai',
    })
    expect(params.ui_mode).toBe('embedded')
    expect(String(params.return_url)).toContain('/billing/return')
    expect(String(params.return_url)).toContain('{CHECKOUT_SESSION_ID}')
    expect(String(params.return_url)).not.toContain('%7B')
    expect(String(params.return_url)).not.toContain('%7b')
    expect(params.success_url).toBeUndefined()
    expect(params.cancel_url).toBeUndefined()
  })

  test('checkoutAfterSuccessPath keeps query strings from same-origin return URLs', () => {
    const resolved = checkoutAfterSuccessPath('https://staging.styleflo.ai/dashboard?tab=telephony', {
      NEXT_PUBLIC_APP_URL: 'https://staging.styleflo.ai',
    })
    expect(resolved).toBe('/dashboard?tab=telephony')
  })

  test('return_url preserves embed payment-confirmed after path', () => {
    const url = stripeEmbeddedReturnUrl('/payment-confirmed', {
      NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
    })
    expect(url).toContain('after=%2Fpayment-confirmed')
    expect(checkoutAfterSuccessPath('https://styleflo.ai/app/?sf_path=/payment-confirmed', {
      NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
      NEXT_PUBLIC_EMBED_PARENT_URL: 'https://styleflo.ai',
      NEXT_PUBLIC_EMBED_EMAIL_VIA_PARENT: 'true',
    })).toBe('/payment-confirmed')
  })

  test('checkout route and billing pages are present in source tree', () => {
    const root = process.cwd()
    expect(readFileSync(join(root, 'src/app/billing/checkout/BillingCheckoutClient.tsx'), 'utf8')).toContain(
      'EmbeddedCheckoutProvider',
    )
    expect(readFileSync(join(root, 'src/app/billing/return/page.tsx'), 'utf8')).toContain(
      '/api/billing/foundation-activation',
    )
    expect(readFileSync(join(root, 'src/app/api/billing/checkout/route.ts'), 'utf8')).toContain(
      'applyEmbeddedCheckoutMode',
    )
  })
})