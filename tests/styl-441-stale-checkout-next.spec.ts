import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import {
  createTestNormalUser,
  createTestSuperadminUser,
} from './test-auth-helper'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!
const PASSWORD = 'Password123!'

const STALE_CHECKOUT_NEXT =
  '/billing/checkout?plan=basic&return_url=/payment-confirmed'

function adminClient() {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function createPendingOwner() {
  const admin = adminClient()
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const email = `styl441-pending-${stamp}@test.styleflo.ai`
  const slug = `styl441-pending-${stamp}`
  const { data: userRes, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { company_name: `STYL441 ${stamp}`, full_name: 'Pat Tester', slug },
  })
  if (error || !userRes.user) throw new Error(error?.message || 'Failed to create pending owner')
  const { data: profile } = await admin.from('profiles').select('tenant_id').eq('id', userRes.user.id).maybeSingle()
  return {
    admin,
    email,
    userId: userRes.user.id,
    tenantId: profile?.tenant_id as string,
    cleanup: async () => {
      await admin.auth.admin.deleteUser(userRes.user!.id)
    },
  }
}

test.describe('STYL-441 stale billing checkout next after reauth', () => {
  test('super admin login with stale checkout next lands on dashboard without creating checkout', async ({
    page,
  }) => {
    let checkoutPostCount = 0
    await page.route('**/api/billing/checkout', async (route) => {
      if (route.request().method() === 'POST') {
        checkoutPostCount += 1
      }
      await route.continue()
    })

    const superadmin = await createTestSuperadminUser()
  try {
      const loginUrl = `/login?next=${encodeURIComponent(STALE_CHECKOUT_NEXT)}&reauth=1`
      await page.goto(loginUrl)
      await page.locator('input[type="email"]').fill(superadmin.user.email!)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()

      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
      await expect(page.getByText('Complete your subscription')).toHaveCount(0)
      expect(checkoutPostCount).toBe(0)
    } finally {
      await superadmin.cleanup()
    }
  })

  test('active tenant owner login with stale checkout next lands on dashboard without creating checkout', async ({
    page,
  }) => {
    let checkoutPostCount = 0
    await page.route('**/api/billing/checkout', async (route) => {
      if (route.request().method() === 'POST') {
        checkoutPostCount += 1
      }
      await route.continue()
    })

    const owner = await createTestNormalUser()
    try {
      const loginUrl = `/login?next=${encodeURIComponent(STALE_CHECKOUT_NEXT)}&reauth=1`
      await page.goto(loginUrl)
      await page.locator('input[type="email"]').fill(owner.user.email!)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()

      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
      await expect(page.getByText('Complete your subscription')).toHaveCount(0)
      expect(checkoutPostCount).toBe(0)
    } finally {
      await owner.cleanup()
    }
  })

  test('super admin opening billing checkout directly is redirected to dashboard', async ({ page }) => {
    let checkoutPostCount = 0
    await page.route('**/api/billing/checkout', async (route) => {
      if (route.request().method() === 'POST') {
        checkoutPostCount += 1
      }
      await route.continue()
    })

    const superadmin = await createTestSuperadminUser()
    try {
      await page.goto('/login')
      await page.locator('input[type="email"]').fill(superadmin.user.email!)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })

      await page.goto(STALE_CHECKOUT_NEXT)
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
      await expect(page.getByText('Complete your subscription')).toHaveCount(0)
      expect(checkoutPostCount).toBe(0)
    } finally {
      await superadmin.cleanup()
    }
  })

  test('pending_checkout user still reaches embedded checkout', async ({ page }) => {
    let checkoutPostCount = 0
    await page.route('**/api/billing/checkout', async (route) => {
      if (route.request().method() === 'POST') {
        checkoutPostCount += 1
        const response = await route.fetch()
        await route.fulfill({ response })
        return
      }
      await route.continue()
    })

    const owner = await createPendingOwner()
    try {
      const { data: tenant } = await owner.admin
        .from('tenants')
        .select('subscription_status, is_active')
        .eq('id', owner.tenantId)
        .maybeSingle()
      expect(tenant?.subscription_status).toBe('pending_checkout')
      expect(tenant?.is_active).toBe(false)

      await page.goto('/login')
      await page.locator('input[type="email"]').fill(owner.email)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()

      await expect(page).toHaveURL(/\/billing\/checkout/, { timeout: 20000 })
      await expect(page.getByText('Complete your subscription')).toBeVisible({ timeout: 20000 })
      expect(checkoutPostCount).toBeGreaterThan(0)
    } finally {
      await owner.cleanup()
    }
  })
})