import { test, expect, type Page, devices } from '@playwright/test'
import { createTestNormalUser, TestUserSession } from './test-auth-helper'

const IPHONE_13_VIEWPORT = devices['iPhone 13'].viewport

test.use({
  viewport: IPHONE_13_VIEWPORT,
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

async function assertDrawerFitsVisibleViewport(page: Page) {
  const fits = await page.evaluate(() => {
    const drawer = document.getElementById('dashboard-mobile-drawer')
    if (!drawer) return { ok: false, reason: 'missing-drawer' }
    const rect = drawer.getBoundingClientRect()
    const vv = window.visualViewport
    const limit = vv?.height ?? window.innerHeight
    const top = vv?.offsetTop ?? 0
    return {
      ok: rect.top >= top - 1 && rect.bottom <= top + limit + 1,
      drawerHeight: rect.height,
      vvHeight: limit,
      innerHeight: window.innerHeight,
    }
  })
  expect(fits.ok, JSON.stringify(fits)).toBe(true)
}

async function scrollDrawerNavToLastItem(page: Page) {
  const navScroller = page.locator('#dashboard-mobile-drawer .overflow-y-auto').first()
  await expect(navScroller).toBeVisible()
  await navScroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  const accountSettings = page.getByRole('button', { name: 'Account Settings' })
  await expect(accountSettings).toBeVisible()
  await accountSettings.click()
  await expect(page.getByRole('heading', { name: /account settings/i })).toBeVisible({ timeout: 15000 })
}

test.describe('Mobile dashboard drawer scrolling', () => {
  let session: TestUserSession

  test.beforeAll(async () => {
    session = await createTestNormalUser()
  })

  test.afterAll(async () => {
    if (session) await session.cleanup()
  })

  test('standalone dashboard: drawer scrolls and last nav item is reachable without moving the main panel', async ({
    page,
  }) => {
    await signInToDashboard(page, session.user.email)
    await page.getByTestId('dashboard-mobile-menu-toggle').tap()
    await expect(page.locator('#dashboard-mobile-drawer')).toBeVisible()
    await assertDrawerFitsVisibleViewport(page)

    const mainScroll = page.locator('main .styleflo-scrollbar').first()
    const mainScrollTopBefore = await mainScroll.evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, 400)
    const mainScrollTopAfter = await mainScroll.evaluate((el) => el.scrollTop)
    expect(mainScrollTopAfter).toBe(mainScrollTopBefore)

    await scrollDrawerNavToLastItem(page)

    await page.getByTestId('dashboard-mobile-menu-toggle').tap()
    const signOut = page.getByTestId('dashboard-sign-out')
    await expect(signOut.getByText('Log out')).toBeVisible()
    const box = await signOut.boundingBox()
    expect(box).not.toBeNull()
    if (box) {
      expect(box.y + box.height).toBeLessThanOrEqual(IPHONE_13_VIEWPORT.height + 2)
    }
    await signOut.tap()
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
  })

  test('embedded dashboard (tall iframe): drawer is pinned to visual viewport and last nav item is reachable', async ({
    page,
  }) => {
    test.setTimeout(90_000)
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
    await frame
      .locator('[data-testid="dashboard-mobile-menu-toggle"]')
      .evaluate((el) => (el as HTMLButtonElement).click())
    await expect(frame.locator('#dashboard-mobile-drawer')).toBeVisible()

    await expect
      .poll(
        async () => page.evaluate(() => (window as Window & { __iframeHeight?: number }).__iframeHeight ?? 0),
        { timeout: 25000 },
      )
      .toBeGreaterThan(IPHONE_13_VIEWPORT.height + 100)

    await expect
      .poll(
        async () => {
          return frame.locator('[data-testid="dashboard-mobile-drawer-aside"]').evaluate((el) => {
            const framed = window.self !== window.top
            const embedMode = sessionStorage.getItem('styleflo_embed_mode')
            const layoutWidth = window.visualViewport?.width ?? window.innerWidth
            return {
              vvAttr: el.getAttribute('data-embed-vv-height'),
              styleHeight: (el as HTMLElement).style.height,
              framed,
              embedMode,
              layoutWidth,
              drawerClass: el.className.includes('translate-x-0'),
            }
          })
        },
        { timeout: 15000 },
      )
      .toMatchObject({ vvAttr: expect.any(String), framed: true, layoutWidth: expect.any(Number) })

    const embedMetrics = await frame.locator('[data-testid="dashboard-mobile-drawer-aside"]').evaluate((el) => {
      const heightAttr = el.getAttribute('data-embed-vv-height')
      const styleHeight = (el as HTMLElement).style.height
      const vv = window.parent === window ? window.visualViewport : window.visualViewport
      return {
        dataVv: heightAttr ? Number(heightAttr) : null,
        styleHeight,
        vvHeight: vv?.height ?? null,
        clientHeight: el.clientHeight,
      }
    })
    expect(embedMetrics.dataVv).toBeGreaterThan(0)
    expect(embedMetrics.styleHeight).toBe(`${embedMetrics.dataVv}px`)
    if (embedMetrics.vvHeight) {
      expect(embedMetrics.clientHeight).toBeLessThanOrEqual(Math.ceil(embedMetrics.vvHeight) + 2)
    }

    const childPage = page.frame({ url: /\/dashboard/ })
    expect(childPage).toBeTruthy()
    await assertDrawerFitsVisibleViewport(childPage!)

    const navScroller = frame.locator('#dashboard-mobile-drawer .overflow-y-auto').first()
    await navScroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await frame.getByRole('button', { name: 'Account Settings' }).tap()

    await frame
      .locator('[data-testid="dashboard-sign-out"]')
      .evaluate((el) => (el as HTMLButtonElement).click())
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