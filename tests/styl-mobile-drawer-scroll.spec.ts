import { test, expect, type Page } from '@playwright/test'
import { createTestNormalUser, TestUserSession } from './test-auth-helper'

async function signInToDashboard(page: Page, email: string) {
  await page.goto('/login')
  await page.locator('input[type="email"]').fill(email)
  await page.locator('input[type="password"]').fill('Password123!')
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
}

async function openDrawerAndReachLogOut(page: Page) {
  await page.getByTestId('dashboard-mobile-menu-toggle').click()
  const drawer = page.locator(`#dashboard-mobile-drawer`)
  await expect(drawer).toBeVisible()

  const signOut = page.getByTestId('dashboard-sign-out')
  await expect(signOut).toBeVisible()
  await expect(signOut.getByText('Log out')).toBeVisible()

  const box = await signOut.boundingBox()
  expect(box).not.toBeNull()
  if (box) {
      expect(box.y + box.height).toBeLessThanOrEqual(844 + 2)
  }

  const mainScroll = page.locator('main .styleflo-scrollbar').first()
  const mainScrollTopBefore = await mainScroll.evaluate((el) => el.scrollTop)
  await page.mouse.wheel(0, 400)
  const mainScrollTopAfter = await mainScroll.evaluate((el) => el.scrollTop)
  expect(mainScrollTopAfter).toBe(mainScrollTopBefore)

  await signOut.click()
}

test.describe('Mobile dashboard drawer scrolling', () => {
  let session: TestUserSession

  test.beforeAll(async () => {
    session = await createTestNormalUser()
  })

  test.afterAll(async () => {
    if (session) await session.cleanup()
  })

  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('standalone dashboard: drawer scrolls and Log out is reachable without moving the main panel', async ({ page }) => {
    await signInToDashboard(page, session.user.email)
    await openDrawerAndReachLogOut(page)
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
  })

  test('embedded dashboard: drawer scrolls and Log out is reachable inside the iframe', async ({ page }) => {
    await page.goto('/playwright-embed-host.html')
    const frame = page.frameLocator('#sf')
    await frame.locator('input[type="email"]').waitFor({ state: 'visible', timeout: 20000 })
    await frame.locator('input[type="email"]').fill(session.user.email)
    await frame.locator('input[type="password"]').fill('Password123!')
    await frame.locator('form button[type="submit"]').click()
    await expect
      .poll(
        async () =>
          frame.locator('[data-testid="dashboard-mobile-menu-toggle"]').count(),
        { timeout: 25000 },
      )
      .toBeGreaterThan(0)

    await frame.getByTestId('dashboard-mobile-menu-toggle').tap()
    const signOut = frame.getByTestId('dashboard-sign-out')
    await expect(signOut.getByText('Log out')).toBeVisible()
    const box = await signOut.boundingBox()
    expect(box).not.toBeNull()
    if (box) {
      expect(box.y + box.height).toBeLessThanOrEqual(844 + 2)
    }
    await signOut.tap()
    await expect
      .poll(
        async () => {
          try {
            return (await frame.locator('input[type="email"]').count()) > 0
          } catch {
            return false
          }
        },
        { timeout: 15000 },
      )
      .toBe(true)
  })
})