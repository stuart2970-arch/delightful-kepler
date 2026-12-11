import './direct-route-test-env'
import { test, expect } from '@playwright/test'
import { createTestUser } from './test-auth-helper'
import { checkoutAfterSuccessPath, stripeEmbeddedReturnUrl } from '@/lib/billing/embedded-checkout'

const SEEDED_TENANT_ID = '10000000-0000-0000-0000-000000000001'

test.describe('Checkout after-handoff query preservation', () => {
  test('mobile bolt-on embedded return keeps the Telephony tab in after=', async ({ request }) => {
    const owner = await createTestUser({ tenantId: SEEDED_TENANT_ID, role: 'owner' })
    try {
      const res = await request.post('/api/billing/checkout', {
        headers: { Authorization: `Bearer ${owner.token}` },
        data: {
          addonCatalogId: 'mobile_addon',
          tenantId: SEEDED_TENANT_ID,
          returnUrl: 'http://127.0.0.1:3001/dashboard?tab=telephony',
        },
      })
      expect(res.status()).toBe(200)
      const json = await res.json()
      expect(json.returnUrl).toContain('session_id={CHECKOUT_SESSION_ID}')
      expect(json.returnUrl).not.toContain('%7B')
      expect(decodeURIComponent(json.returnUrl)).toContain('after=/dashboard?tab=telephony')
    } finally {
      await owner.cleanup()
    }
  })

  test('billing return forwards tab and checkout_status to the dashboard', async ({ page }) => {
    const owner = await createTestUser({ tenantId: SEEDED_TENANT_ID, role: 'owner' })
    try {
      await page.goto('/login')
      await page.locator('input[type="email"]').fill(owner.user.email)
      await page.locator('input[type="password"]').fill('Password123!')
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })

      await page.route('**/api/billing/session-details**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'complete', payment_status: 'paid' }),
        })
      })
      await page.route('**/api/billing/foundation-activation**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ready: true }),
        })
      })

      const embeddedReturn = stripeEmbeddedReturnUrl('/dashboard?tab=telephony', {
        NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3001',
      })
      const returnUrl = new URL(embeddedReturn)
      returnUrl.searchParams.set('session_id', 'cs_test_mock_handoff')
      await page.goto(`${returnUrl.pathname}${returnUrl.search}`)

      await expect(page).toHaveURL(/\/dashboard\?tab=telephony/, { timeout: 20000 })
      await expect(page.locator('main.flex-1')).toContainText(/Payment received/i, { timeout: 15000 })
      await expect(page.locator('main.flex-1')).toContainText(/Phone Calls|Phone Channel/i, { timeout: 15000 })
      expect(checkoutAfterSuccessPath('http://127.0.0.1:3001/dashboard?tab=telephony', {
        NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3001',
      })).toBe('/dashboard?tab=telephony')
    } finally {
      await owner.cleanup()
    }
  })
})