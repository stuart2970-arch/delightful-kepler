import { test, expect, type Page } from '@playwright/test'
import { createTestNormalUser, type TestUserSession } from './test-auth-helper'

async function signInToDashboardInFrame(frame: ReturnType<Page['frameLocator']>, email: string) {
  await frame.locator('input[type="email"]').fill(email)
  await frame.locator('input[type="password"]').fill('Password123!')
  await frame.locator('form button[type="submit"]').click()
  await expect
    .poll(
      async () => frame.locator('[data-testid="dashboard-mobile-menu-toggle"]').count(),
      { timeout: 25000 },
    )
    .toBeGreaterThan(0)
}

test.describe('STYL-440 / STYL-221 / STYL-223 embed and login UX', () => {
  let session: TestUserSession

  test.beforeAll(async () => {
    session = await createTestNormalUser()
  })

  test.afterAll(async () => {
    if (session) await session.cleanup()
  })

  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true })

  test('embedded: iframe height shrinks after mobile menu logout', async ({ page }) => {
    test.setTimeout(60_000)
    await page.goto('/playwright-embed-host.html')
    const frame = page.frameLocator('#sf')
    await frame.locator('input[type="email"]').waitFor({ state: 'visible', timeout: 20000 })

    const loginHeightBeforeDashboard = await page.evaluate(
      () => window.__iframeHeight as number,
    )

    await signInToDashboardInFrame(frame, session.user.email)

    await expect
      .poll(async () => page.evaluate(() => window.__iframeHeight as number), { timeout: 25000 })
      .toBeGreaterThan(Math.max(loginHeightBeforeDashboard + 200, 700))

    await frame.getByTestId('dashboard-mobile-menu-toggle').click()
    await expect(frame.locator('#dashboard-mobile-drawer')).toBeVisible()

    const heightWithDrawerOpen = await page.evaluate(() => window.__iframeHeight as number)
    expect(heightWithDrawerOpen).toBeGreaterThan(500)

    await frame.getByTestId('dashboard-sign-out').tap()

    await expect
      .poll(
        async () => {
          try {
            return (await frame.locator('input[type="email"]').count()) > 0
          } catch {
            return false
          }
        },
        { timeout: 20000 },
      )
      .toBe(true)

    await expect
      .poll(async () => page.evaluate(() => window.__iframeHeight as number), { timeout: 15000 })
      .toBeLessThan(heightWithDrawerOpen - 80)

    const loginHeight = await page.evaluate(() => window.__iframeHeight as number)
    expect(loginHeight).toBeLessThan(1100)
    const topNavBreakouts = await page.evaluate(() => window.__topNav.length)
    expect(topNavBreakouts).toBe(0)
  })

  test('password sign-in does not show the credentials form again before the dashboard loads', async ({ page }) => {
    await page.goto('/login?embed=styleflo')
    await page.locator('input[type="email"]').fill(session.user.email)
    await page.locator('input[type="password"]').fill('Password123!')
    await page.locator('form button[type="submit"]').click()

    let exposedCredentialsForm = false
    await expect
      .poll(
        async () => {
          if (/\/dashboard/.test(page.url())) return 'done'
          const formVisible = await page.getByTestId('login-credentials-form').isVisible()
          const redirecting = await page.getByTestId('login-redirecting').isVisible()
          const signingInButton = page.getByRole('button', { name: /Signing In/i })
          const signingInVisible = await signingInButton.isVisible().catch(() => false)
          if (formVisible && !redirecting && !signingInVisible) {
            exposedCredentialsForm = true
          }
          return 'pending'
        },
        { timeout: 20000, intervals: [50, 100, 150] },
      )
      .toBe('done')

    expect(exposedCredentialsForm).toBe(false)
    await expect(page).toHaveURL(/\/dashboard/)
  })

  test('sign-up success shows verification copy and the sign-in form', async ({ page }) => {
    const email = `styl440-register-${Date.now()}@test.styleflo.ai`

    await page.route('**/auth/v1/signup**', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '11111111-1111-1111-1111-111111111111',
          aud: 'authenticated',
          role: '',
          email,
          phone: '',
          confirmation_sent_at: new Date().toISOString(),
          app_metadata: { provider: 'email', providers: ['email'] },
          user_metadata: {},
          identities: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          is_anonymous: false,
        }),
      })
    })

    await page.goto('/login?mode=register')
    await page.getByTestId('business-category-common').selectOption('gcid:hair_salon')
    await page.locator('input[placeholder="Sarah Jenkins"]').fill('Test Owner')
    await page.locator('input[placeholder="StyleFlo Lounge"]').fill(`STYL440 Salon ${Date.now()}`)
    await expect(page.getByText('Available')).toBeVisible({ timeout: 15000 })
    await page.locator('input[type="email"]').fill(email)
    await page.locator('input[type="password"]').fill('Password123!')
    await page.locator('#loginTermsAccepted').check()
    await page.getByRole('button', { name: 'Create Account' }).click()

    const successPanel = page.getByTestId('register-success-panel')
    await expect(successPanel).toBeVisible({ timeout: 15000 })
    await expect(successPanel).toContainText('verify your account first')
    await expect(successPanel).toContainText('sign in below')
    await expect(page.getByTestId('login-credentials-form')).toBeVisible()
    await expect(page.getByRole('button', { name: /Sign In with Password/i })).toBeVisible()
    await expect(page.getByPlaceholder('you@example.com')).toHaveValue(email)
  })
})