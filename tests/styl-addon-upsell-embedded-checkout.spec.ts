import './direct-route-test-env'
import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createTestUser, type TestUserSession } from './test-auth-helper'
import { tierAtStep } from '../src/lib/billing/sliding-addon-tiers'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const ISOLATED_TENANT = '43500000-0000-4000-8000-000000000435'

type SlidingCategory = 'landline' | 'mobile' | 'voice_pack' | 'sms_pack'

const CATEGORY_CONFIG: Record<
  SlidingCategory,
  {
    dashboardPath: string
    openModal: (frame: ReturnType<import('@playwright/test').Page['frameLocator']>) => Promise<void>
    subscribeLabel: RegExp
    catalogId: string
    expectedPricePence: number
  }
> = {
  landline: {
    dashboardPath: '/dashboard?tab=telephony&embed=styleflo',
    catalogId: 'landline_addon',
    expectedPricePence: 899,
    openModal: async (frame) => {
      await frame.getByRole('button', { name: /Add Landline/i }).first().click()
      await expect(frame.getByRole('heading', { name: 'Add a Landline Number' })).toBeVisible({
        timeout: 20000,
      })
    },
    subscribeLabel: /Subscribe at/i,
  },
  mobile: {
    dashboardPath: '/dashboard?tab=telephony&embed=styleflo',
    catalogId: 'mobile_addon',
    expectedPricePence: 1099,
    openModal: async (frame) => {
      await frame.getByRole('button', { name: /Add Mobile/i }).first().click()
      await expect(frame.getByRole('heading', { name: 'Add a Mobile Number' })).toBeVisible({
        timeout: 20000,
      })
    },
    subscribeLabel: /Subscribe at/i,
  },
  voice_pack: {
    dashboardPath: '/dashboard?tab=billing&embed=styleflo',
    catalogId: 'voice_pack_20',
    expectedPricePence: 1499,
    openModal: async (frame) => {
      await expect(frame.getByRole('heading', { name: 'One-off packs' })).toBeVisible({ timeout: 20000 })
      await frame.getByRole('button', { name: /Purchase Voice Minutes/i }).click()
    },
    subscribeLabel: /Purchase .* Voice Minutes/i,
  },
  sms_pack: {
    dashboardPath: '/dashboard?tab=billing&embed=styleflo',
    catalogId: 'sms_pack_100',
    expectedPricePence: 599,
    openModal: async (frame) => {
      await expect(frame.getByRole('heading', { name: 'One-off packs' })).toBeVisible({ timeout: 20000 })
      await frame.getByRole('button', { name: /Purchase SMS Credits/i }).click()
    },
    subscribeLabel: /Purchase .* messages/i,
  },
}

async function iframeLocation(page: import('@playwright/test').Page): Promise<string> {
  return page.locator('#sf').evaluate((el: HTMLIFrameElement) => {
    try {
      const win = el.contentWindow
      if (!win) return ''
      return `${win.location.pathname}${win.location.search}`
    } catch {
      return ''
    }
  })
}

async function navigateEmbedIframe(page: import('@playwright/test').Page, path: string) {
  await page.evaluate((targetPath) => {
    const frame = document.getElementById('sf') as HTMLIFrameElement | null
    if (!frame) throw new Error('embed iframe #sf missing')
    frame.style.height = '1200px'
    frame.src = targetPath
  }, path)
}

test.describe('AddOnUpsellModal embedded checkout in styleflo iframe', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key')

  let admin: SupabaseClient
  let session: TestUserSession

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const { error: tenantError } = await admin.from('tenants').upsert({
      id: ISOLATED_TENANT,
      tenant_id: ISOLATED_TENANT,
      company_name: 'Addon Embedded Checkout Test',
      slug: 'addon-embedded-checkout-435',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
    })
    expect(tenantError).toBeNull()

    session = await createTestUser({ tenantId: ISOLATED_TENANT, role: 'owner' })
  })

  test.afterAll(async () => {
    if (admin) {
      await admin.from('profiles').delete().eq('tenant_id', ISOLATED_TENANT)
      await admin.from('tenants').delete().eq('id', ISOLATED_TENANT)
    }
    if (session) await session.cleanup()
  })

  async function loginInEmbed(page: import('@playwright/test').Page) {
    await page.goto('/playwright-embed-host.html')
    const frame = page.frameLocator('#sf')
    await frame.locator('input[type="email"]').waitFor({ state: 'visible', timeout: 20000 })
    await frame.locator('input[type="email"]').fill(session.user.email)
    await frame.locator('input[type="password"]').fill('Password123!')
    await frame.locator('form button[type="submit"]').click()
    await expect
      .poll(async () => iframeLocation(page), { timeout: 25000 })
      .toMatch(/\/dashboard/)
  }

  test('session_id embedded checkout path is not treated as Foundation signup (no dashboard bounce)', async ({
    page,
  }) => {
    await page.goto('/login')
    await page.locator('input[type="email"]').fill(session.user.email)
    await page.locator('input[type="password"]').fill('Password123!')
    await page.locator('form button[type="submit"]').click()
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })

    await page.goto('/billing/checkout?session_id=cs_test_addon_embed_gate')
    await expect(page).toHaveURL(/\/billing\/checkout/, { timeout: 15000 })
    expect(page.url()).not.toMatch(/\/dashboard\/?$/)
  })

  for (const category of ['landline', 'mobile', 'voice_pack', 'sms_pack'] as const) {
    test(`${category}: purchase opens embedded checkout inside embed iframe with catalogue price`, async ({
      page,
      request,
    }) => {
      test.setTimeout(90_000)
      const config = CATEGORY_CONFIG[category]
      const addonsRes = await request.get(`/api/billing/addons?category=${category}`)
      expect(addonsRes.status()).toBe(200)
      const addonsBody = await addonsRes.json()
      const list = Array.isArray(addonsBody) ? addonsBody : addonsBody.addons || []
      const catalogItem = list.find((item: { id?: string }) => item.id === config.catalogId)
      expect(catalogItem).toBeTruthy()
      const tier0 = tierAtStep(catalogItem, 0)
      expect(tier0.pricePence).toBe(config.expectedPricePence)

      let checkoutPayload: Record<string, unknown> | null = null
      const captureCheckout = async (route: import('@playwright/test').Route) => {
        if (route.request().method() === 'POST') {
          checkoutPayload = route.request().postDataJSON() as Record<string, unknown>
        }
        await route.continue()
      }
      await page.route('**/api/billing/checkout', captureCheckout)

      await loginInEmbed(page)
      await navigateEmbedIframe(page, config.dashboardPath)

      const frame = page.frameLocator('#sf')
      if (category === 'landline' || category === 'mobile') {
        await expect(frame.getByText('Phone Channel Required').first()).toBeVisible({ timeout: 20000 })
      }

      await config.openModal(frame)
      const purchaseButton = frame.getByRole('button', { name: config.subscribeLabel })
      await purchaseButton.evaluate((button) => button.click())

      await expect.poll(() => checkoutPayload).not.toBeNull()
      expect(checkoutPayload?.customPricePence).toBe(tier0.pricePence)

      await expect
        .poll(async () => iframeLocation(page), { timeout: 25000 })
        .toMatch(/\/billing\/checkout/)
      const location = await iframeLocation(page)
      expect(location).toContain('session_id=')
      expect(location).not.toMatch(/^\/dashboard\/?$/)

      const expectedHeading =
        category === 'voice_pack' || category === 'sms_pack'
          ? 'Complete your purchase'
          : 'Complete your subscription'
      await expect
        .poll(async () => frame.getByRole('heading', { name: expectedHeading }).isVisible(), {
          timeout: 25000,
        })
        .toBe(true)

      const topNav = await page.evaluate(() => (window as Window & { __topNav?: string[] }).__topNav || [])
      expect(topNav.length).toBe(0)

      await page.unroute('**/api/billing/checkout', captureCheckout)
    })
  }
})