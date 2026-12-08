import { test, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import Stripe from 'stripe'
import { createTestUser } from './test-auth-helper'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!
const GLOBEX = '10000000-0000-0000-0000-000000000002'
const PASSWORD = 'Password123!'

function adminClient() {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function fillRegisterForm(page: Page, input: { company: string; name: string; email: string }) {
  await page.goto('/register')
  await page.getByTestId('business-category-common').selectOption('gcid:hair_salon')
  await page.getByPlaceholder('e.g. StyleFlo Beauty Lounge').fill(input.company)
  await expect(page.getByText('Available')).toBeVisible({ timeout: 15000 })
  await page.getByPlaceholder('e.g. Sarah Jenkins').fill(input.name)
  await page.getByPlaceholder('sarah@salon.com').fill(input.email)
  await page.getByPlaceholder('••••••••••••').fill(PASSWORD)
  await page.locator('#termsAccepted').check()
}

async function createPendingOwner(slugPrefix: string) {
  const admin = adminClient()
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
  const email = `styl439-${slugPrefix}-${stamp}@test.styleflo.ai`
  const slug = `styl439-${slugPrefix}-${stamp}`
  const { data: userRes, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { company_name: `STYL439 ${slugPrefix}`, full_name: 'Pat Tester', slug },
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

test.describe('STYL-439 Foundation checkout gate and 14-day trial', () => {
  test('register form shows popular business category picker copy', async ({ page }) => {
    await page.goto('/register')
    await expect(page.getByLabel('Popular business categories')).toBeVisible()
    const commonSelect = page.getByTestId('business-category-common')
    await expect(commonSelect).toBeVisible()
    await expect(commonSelect.locator('option').first()).toHaveText('Choose a popular business category')
  })

  test('a new email sign-up opens mock Checkout as a 14-day trial subscription with no charge', async ({ page }) => {
    const stamp = `${Date.now()}`
    const email = `styl439-signup-${stamp}@test.styleflo.ai`
    await page.route('https://checkout.stripe.com/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>Checkout</title><p>Checkout</p>',
      })
    })
    let checkoutBody: Record<string, unknown> | null = null
    await page.route('**/api/billing/checkout', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      const response = await route.fetch()
      checkoutBody = (await response.json()) as Record<string, unknown>
      await route.fulfill({ response })
    })

    await fillRegisterForm(page, {
      company: `STYL439 Signup ${stamp}`,
      name: 'Pat Tester',
      email,
    })
    await page.getByRole('button', { name: /Continue to Checkout/i }).click()
    await expect(page).toHaveURL(/\/billing\/checkout/, { timeout: 20000 })
    await expect.poll(() => checkoutBody).not.toBeNull()
    expect(checkoutBody?.clientSecret).toContain('cs_test_mock')
    expect(checkoutBody?.embedded).toBe(true)
    expect(checkoutBody?.mode).toBe('subscription')
    expect(checkoutBody?.subscription_data?.trial_period_days).toBe(14)
    expect(checkoutBody?.amount_total).toBe(0)
    expect(checkoutBody?.payment_method_collection).toBe('always')

    const admin = adminClient()
    const { data: { users } } = await admin.auth.admin.listUsers()
    const created = users.find((user) => user.email === email)
    if (created?.id) await admin.auth.admin.deleteUser(created.id)
  })

  test('email-confirm then sign-in is sent to checkout and cannot open the dashboard unpaid', async ({ page }) => {
    const owner = await createPendingOwner('confirm')
    try {
      const { data: tenant } = await owner.admin
        .from('tenants')
        .select('subscription_status, is_active')
        .eq('id', owner.tenantId)
        .maybeSingle()
      expect(tenant?.subscription_status).toBe('pending_checkout')
      expect(tenant?.is_active).toBe(false)

      await page.route('https://checkout.stripe.com/**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<!doctype html><title>Checkout</title><p>Checkout</p>',
        })
      })

      await page.goto('/login')
      await page.locator('input[type="email"]').fill(owner.email)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/billing\/checkout/, { timeout: 20000 })
      expect(page.url()).not.toMatch(/\/dashboard(\?|$)/)

      await page.goto('/dashboard')
      await expect(page).toHaveURL(/\/billing\/checkout/, { timeout: 20000 })
      expect(page.url()).not.toMatch(/\/dashboard(\?|$)/)
    } finally {
      await owner.cleanup()
    }
  })

  test('a checkout failure on register shows an error and retry and stays off the dashboard', async ({ page }) => {
    const stamp = `${Date.now()}`
    const email = `styl439-fail-${stamp}@test.styleflo.ai`
    await page.route('**/api/billing/checkout', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({}),
        })
        return
      }
      await route.continue()
    })

    await fillRegisterForm(page, {
      company: `STYL439 Fail ${stamp}`,
      name: 'Pat Tester',
      email,
    })
    await page.getByRole('button', { name: /Continue to Checkout/i }).click()
    await expect(page.getByTestId('checkout-retry')).toBeVisible({ timeout: 20000 })
    await expect(page.getByText(/could not start checkout/i)).toBeVisible()
    await expect(page).toHaveURL(/\/register/)
    expect(page.url()).not.toMatch(/\/dashboard/)

    const admin = adminClient()
    const { data: { users } } = await admin.auth.admin.listUsers()
    const created = users.find((user) => user.email === email)
    if (created?.id) await admin.auth.admin.deleteUser(created.id)
  })

  test('mocked checkout.session.completed makes the dashboard reachable during the trial', async ({ page, request }) => {
    const owner = await createPendingOwner('webhook')
    try {
      const trialEnd = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60
      const payload = JSON.stringify({
        id: `evt_styl439_e2e_${Date.now()}`,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: `cs_styl439_e2e_${Date.now()}`,
            customer: `cus_styl439_e2e_${Date.now()}`,
            customer_details: { email: owner.email },
            metadata: { tenant_id: owner.tenantId, plan_tier: 'base_tier' },
            subscription: { status: 'trialing', trial_end: trialEnd },
          },
        },
      })
      const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || ''
      const webhook = await request.post('/api/webhooks/stripe', {
        headers: {
          'content-type': 'application/json',
          'stripe-signature': Stripe.webhooks.generateTestHeaderString({
            payload,
            secret: webhookSecret,
          }),
        },
        data: payload,
      })
      expect(webhook.status()).toBe(200)

      const { data: tenant } = await owner.admin
        .from('tenants')
        .select('is_active, subscription_status, trial_ends_at')
        .eq('id', owner.tenantId)
        .maybeSingle()
      expect(tenant?.subscription_status).toBe('trialing')
      expect(tenant?.is_active).toBe(true)
      expect(tenant?.trial_ends_at).toBeTruthy()

      await page.goto('/login')
      await page.locator('input[type="email"]').fill(owner.email)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
    } finally {
      await owner.cleanup()
    }
  })

  test('superadmin and already-active tenants still open the dashboard', async ({ page }) => {
    const superadmin = await createTestUser({ tenantId: GLOBEX, role: 'owner', isSuperAdmin: true })
    const activeOwner = await createTestUser({ tenantId: GLOBEX, role: 'owner' })
    const pendingSuper = await createPendingOwner('super')
    try {
      await pendingSuper.admin
        .from('profiles')
        .update({ is_super_admin: true })
        .eq('id', pendingSuper.userId)

      await page.goto('/login')
      await page.locator('input[type="email"]').fill(activeOwner.user.email as string)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })

      await page.context().clearCookies()
      await page.goto('/login')
      await page.locator('input[type="email"]').fill(superadmin.user.email as string)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })

      await page.context().clearCookies()
      await page.goto('/login')
      await page.locator('input[type="email"]').fill(pendingSuper.email)
      await page.locator('input[type="password"]').fill(PASSWORD)
      await page.locator('form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
    } finally {
      await pendingSuper.cleanup()
      await superadmin.cleanup()
      await activeOwner.cleanup()
    }
  })

  test('Google register redirect includes Foundation checkout', async ({ page }) => {
    let captured = ''
    await page.route('**/*', async (route) => {
      const url = route.request().url()
      if (url.includes('/auth/v1/authorize') || url.includes('accounts.google.com')) {
        captured = url
        await route.abort()
        return
      }
      await route.continue()
    })
    await page.goto('/register')
    await page.getByTestId('business-category-common').selectOption('gcid:hair_salon')
    await page.getByRole('button', { name: /1-Click with Google/i }).click({ force: true })
    await expect.poll(() => captured, { timeout: 15000 }).not.toBe('')
    let decoded = captured
    for (let i = 0; i < 5 && !decoded.includes('/billing/checkout'); i += 1) {
      decoded = decodeURIComponent(decoded)
    }
    expect(decoded).toContain('/billing/checkout')
    await page.unroute('**/*')
  })
})
