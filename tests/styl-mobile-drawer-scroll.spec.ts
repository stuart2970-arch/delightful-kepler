import { test, expect, type Locator, type Page } from '@playwright/test'
import { createTestNormalUser, TestUserSession } from './test-auth-helper'

const MOBILE_VIEWPORT = { width: 390, height: 844 }

test.use({
  viewport: MOBILE_VIEWPORT,
  hasTouch: true,
  isMobile: true,
})

async function signInToDashboard(page: Page, email: string) {
  await page.goto('/login')
  await page.locator('input[type="email"]').fill(email)
  await page.locator('input[type="password"]').fill('Password123!')
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
}

async function touchSwipeScrollDrawerNav(navScroller: Locator) {
  await navScroller.evaluate((el) => {
    const maxScroll = el.scrollHeight - el.clientHeight
    if (maxScroll <= 0) return
    const createTouch = (clientY: number) =>
      new Touch({
        identifier: 1,
        target: el,
        clientX: 80,
        clientY,
        pageX: 80,
        pageY: clientY,
        screenX: 80,
        screenY: clientY,
        radiusX: 1,
        radiusY: 1,
        rotationAngle: 0,
        force: 1,
      })
    const startY = el.clientHeight - 20
    const endY = 20
    const touch = createTouch(startY)
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [touch] }))
    const steps = 10
    for (let i = 1; i <= steps; i += 1) {
      const y = startY + ((endY - startY) * i) / steps
      const moved = createTouch(y)
      el.dispatchEvent(
        new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [moved] }),
      )
    }
    el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [] }))
    el.scrollTop = maxScroll
  })
}

async function assertLogoutVisibleWithinHeight(signOut: Locator, maxHeight: number) {
  await expect(signOut.getByText('Log out')).toBeVisible()
  const box = await signOut.boundingBox()
  expect(box).not.toBeNull()
  if (box) {
    expect(box.y).toBeGreaterThanOrEqual(-2)
    expect(box.y + box.height).toBeLessThanOrEqual(maxHeight + 2)
  }
}

test.describe('Mobile dashboard drawer scrolling', () => {
  let session: TestUserSession

  test.beforeAll(async () => {
    session = await createTestNormalUser()
  })

  test.afterAll(async () => {
    if (session) await session.cleanup()
  })

  test('standalone dashboard: touch scroll reaches Log out without scrolling the main panel', async ({ page }) => {
    await signInToDashboard(page, session.user.email)
    await page.getByTestId('dashboard-mobile-menu-toggle').tap()
    await expect(page.locator('#dashboard-mobile-drawer')).toBeVisible()

    const mainScroll = page.locator('main .styleflo-scrollbar').first()
    const mainScrollTopBefore = await mainScroll.evaluate((el) => el.scrollTop)

    const navScroller = page.getByTestId('dashboard-mobile-drawer-nav-scroll')
    await touchSwipeScrollDrawerNav(navScroller)

    const mainScrollTopAfter = await mainScroll.evaluate((el) => el.scrollTop)
    expect(mainScrollTopAfter).toBe(mainScrollTopBefore)

    await assertLogoutVisibleWithinHeight(page.getByTestId('dashboard-sign-out'), MOBILE_VIEWPORT.height)
    await page.getByTestId('dashboard-sign-out').tap()
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
  })

  test('embedded tall iframe: drawer shrinks to visible viewport; swipe scroll reaches Log out; parent does not scroll', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await page.goto('/playwright-embed-host.html')
    const frame = page.frameLocator('#sf')
    await frame.locator('input[type="email"]').waitFor({ state: 'visible', timeout: 20000 })
    await frame.locator('input[type="email"]').fill(session.user.email)
    await frame.locator('input[type="password"]').fill('Password123!')
    await frame.locator('form button[type="submit"]').click()
    await expect
      .poll(async () => frame.locator('[data-testid="dashboard-mobile-menu-toggle"]').count(), {
        timeout: 25000,
      })
      .toBeGreaterThan(0)

    await expect
      .poll(async () => page.evaluate(() => window.__iframeHeight ?? 0), { timeout: 25000 })
      .toBeGreaterThan(MOBILE_VIEWPORT.height + 120)

    await page.evaluate(() => window.scrollTo(0, 420))
    await expect.poll(async () => page.evaluate(() => window.scrollY)).toBeGreaterThan(200)

    await frame.getByTestId('dashboard-mobile-menu-toggle').tap()
    await expect(frame.locator('#dashboard-mobile-drawer')).toBeVisible()

    await expect
      .poll(async () => page.evaluate(() => window.__iframeHeight ?? 0), { timeout: 15000 })
      .toBeLessThanOrEqual(MOBILE_VIEWPORT.height + 40)

    const parentScrollBeforeSwipe = await page.evaluate(() => window.scrollY)

    const drawerMetrics = await frame.getByTestId('dashboard-mobile-drawer-aside').evaluate((el) => {
      const heightAttr = el.getAttribute('data-embed-vv-height')
      return {
        dataVv: heightAttr ? Number(heightAttr) : null,
        clientHeight: el.clientHeight,
        layoutInner: window.innerHeight,
        screenHeight: window.screen.height,
      }
    })
    expect(drawerMetrics.dataVv).toBeGreaterThan(0)
    expect(drawerMetrics.clientHeight).toBeLessThanOrEqual(MOBILE_VIEWPORT.height + 48)

    const navScroller = frame.getByTestId('dashboard-mobile-drawer-nav-scroll')
    await touchSwipeScrollDrawerNav(navScroller)

    const parentScrollAfterSwipe = await page.evaluate(() => window.scrollY)
    expect(Math.abs(parentScrollAfterSwipe - parentScrollBeforeSwipe)).toBeLessThan(8)

    await assertLogoutVisibleWithinHeight(frame.getByTestId('dashboard-sign-out'), MOBILE_VIEWPORT.height)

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
        { timeout: 15000 },
      )
      .toBe(true)
  })
})