import './direct-route-test-env'
import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { createTestUser, type TestUserSession } from './test-auth-helper'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const ISOLATED_TENANT = '43500000-0000-4000-8000-000000000436'

const STASH_KEY = 'styleflo_embedded_checkout_payload'

async function login(page: import('@playwright/test').Page, session: TestUserSession) {
  await page.goto('/login')
  await page.locator('input[type="email"]').fill(session.user.email)
  await page.locator('input[type="password"]').fill('Password123!')
  await page.locator('form button[type="submit"]').click()
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
}

async function stashCheckoutPayload(
  page: import('@playwright/test').Page,
  payload: { sessionId: string; clientSecret: string; checkoutMode: 'payment' | 'subscription' },
) {
  await page.evaluate(
    ({ key, body }) => {
      sessionStorage.setItem(key, JSON.stringify(body))
    },
    {
      key: STASH_KEY,
      body: payload,
    },
  )
}

test.describe('Embedded checkout page heading from session mode', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key')

  let session: TestUserSession

  test.beforeAll(async () => {
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error: tenantError } = await admin.from('tenants').upsert({
      id: ISOLATED_TENANT,
      tenant_id: ISOLATED_TENANT,
      company_name: 'Checkout Heading Test',
      slug: 'checkout-heading-436',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
    })
    expect(tenantError).toBeNull()
    session = await createTestUser({ tenantId: ISOLATED_TENANT, role: 'owner' })
  })

  test.afterAll(async () => {
    if (session) await session.cleanup()
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    await admin.from('profiles').delete().eq('tenant_id', ISOLATED_TENANT)
    await admin.from('tenants').delete().eq('id', ISOLATED_TENANT)
  })

  test('one-off payment session shows purchase copy', async ({ page }) => {
    await login(page, session)
    await stashCheckoutPayload(page, {
      sessionId: 'cs_test_mock_payment',
      clientSecret: 'cs_test_mock_payment_secret_mock',
      checkoutMode: 'payment',
    })
    await page.goto('/billing/checkout?session_id=cs_test_mock_payment')
    await expect(page.getByRole('heading', { name: 'Complete your purchase' })).toBeVisible({
      timeout: 20000,
    })
    await expect(page).toHaveTitle(/Complete your purchase/)
  })

  test('subscription session shows subscription copy', async ({ page }) => {
    await login(page, session)
    await stashCheckoutPayload(page, {
      sessionId: 'cs_test_mock',
      clientSecret: 'cs_test_mock_secret_mock',
      checkoutMode: 'subscription',
    })
    await page.goto('/billing/checkout?session_id=cs_test_mock')
    await expect(page.getByRole('heading', { name: 'Complete your subscription' })).toBeVisible({
      timeout: 20000,
    })
    await expect(page).toHaveTitle(/Complete your subscription/)
  })
})