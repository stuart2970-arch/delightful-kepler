import { test, expect } from '@playwright/test'
import { createTestNormalUser, type TestUserSession } from './test-auth-helper'

test.describe('Billing return page activation poll', () => {
  let session: TestUserSession

  test.beforeAll(async () => {
    session = await createTestNormalUser()
  })

  test.afterAll(async () => {
    await session?.cleanup()
  })

  test('still redirects when session-details fails but activation becomes ready', async ({ page }) => {
    await page.goto('/login')
    await page.locator('input[type="email"]').fill(session.user.email)
    await page.locator('input[type="password"]').fill('Password123!')
    await page.locator('form button[type="submit"]').click()
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })

    let activationCalls = 0
    await page.route('**/api/billing/session-details**', async (route) => {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Checkout session not found' }),
      })
    })
    await page.route('**/api/billing/foundation-activation**', async (route) => {
      activationCalls += 1
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ready: activationCalls >= 2 }),
      })
    })

    const after = encodeURIComponent('/dashboard?tab=telephony')
    await page.goto(`/billing/return?session_id=cs_test_mock_poll&after=${after}`)

    await expect(page).toHaveURL(/\/dashboard\?tab=telephony/, { timeout: 20000 })
    await expect(page.locator('main.flex-1')).toContainText(/Payment received/i, { timeout: 15000 })
    await expect(page).not.toHaveURL(/session_id=/)
    expect(activationCalls).toBeGreaterThanOrEqual(2)
  })
})