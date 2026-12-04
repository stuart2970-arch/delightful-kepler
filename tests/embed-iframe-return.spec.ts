import { test, expect } from '@playwright/test'
import { createTestUser, TestUserSession } from './test-auth-helper'

const SEEDED_TENANT_ID = '10000000-0000-0000-0000-000000000001'

test.describe('iframe deep links stay inside the app', () => {
  test('a safe sf_path to /settings is honoured before the dashboard bounce', async ({ request }) => {
    const res = await request.get(
      `/?sf_path=${encodeURIComponent('/settings')}&code=abc&token_hash=th&next=${encodeURIComponent('/dashboard')}`,
      { maxRedirects: 0 },
    )
    expect(res.status()).toBeGreaterThanOrEqual(300)
    expect(res.status()).toBeLessThan(400)
    const location = res.headers().location || ''
    const dest = new URL(location, 'http://localhost:3001')
    expect(dest.pathname).toBe('/settings')
    expect(dest.searchParams.get('code')).toBe('abc')
    expect(dest.searchParams.get('token_hash')).toBe('th')
    expect(dest.searchParams.get('next')).toBe('/dashboard')
    expect(dest.pathname).not.toBe('/login')
    expect(location).not.toContain('app.styleflo.ai')
  })

  test('an off-site sf_path still falls through to /dashboard', async ({ request }) => {
    const res = await request.get(`/?sf_path=${encodeURIComponent('https://evil.example/phish')}`, {
      maxRedirects: 0,
    })
    expect(res.status()).toBeGreaterThanOrEqual(300)
    expect(res.status()).toBeLessThan(400)
    const dest = new URL(res.headers().location || '', 'http://localhost:3001')
    expect(dest.pathname).toBe('/dashboard')
    expect(dest.hostname).not.toBe('evil.example')
  })

  test('login ?code= with next=checkout navigates once and keeps next', async ({ page }) => {
    const hits: string[] = []
    await page.route('**/auth/callback**', async (route) => {
      hits.push(route.request().url())
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>callback</title><p>callback</p>',
      })
    })
    await page.route('**/settings**', async (route) => {
      hits.push(route.request().url())
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>settings</title>',
      })
    })

    const next = '/api/billing/checkout?plan=foundation'
    await page.goto(
      `/login?code=pw-code&next=${encodeURIComponent(next)}&sf_path=${encodeURIComponent('/settings')}`,
    )
    await expect.poll(() => hits.filter((url) => url.includes('/auth/callback')).length, {
      timeout: 15000,
    }).toBe(1)

    const callbackHits = hits.filter((url) => url.includes('/auth/callback'))
    expect(callbackHits[0]).toContain('code=pw-code')
    expect(decodeURIComponent(callbackHits[0])).toContain(next)
    expect(hits.some((url) => new URL(url).pathname === '/settings')).toBe(false)
    expect(page.url()).not.toContain('app.styleflo.ai')
  })
})

test.describe('Stripe checkout cancel returns to the WordPress shell', () => {
  let owner: TestUserSession

  test.beforeAll(async () => {
    owner = await createTestUser({ tenantId: SEEDED_TENANT_ID, role: 'owner' })
  })

  test.afterAll(async () => {
    await owner?.cleanup()
  })

  test('cancel_url keeps styleflo.ai/app/?sf_path= and does not use the app host', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      data: {
        plan: 'foundation',
        returnUrl: 'https://styleflo.ai/app/?sf_path=/payment-confirmed',
      },
    })
    const body = await res.text()
    expect(res.status(), body).toBe(200)
    const json = JSON.parse(body)
    expect(json.success_url).toContain('https://styleflo.ai/app/')
    expect(json.success_url).toContain('payment-confirmed')
    expect(json.success_url).toContain('checkout_status=success')
    expect(json.cancel_url).toContain('https://styleflo.ai/app/')
    expect(json.cancel_url).toContain('sf_path=%2Fregister')
    expect(json.cancel_url).toContain('checkout_status=cancelled')
    expect(json.cancel_url).not.toContain('app.styleflo.ai')
    expect(json.success_url).not.toContain('app.styleflo.ai')
    expect(json.subscription_data?.trial_period_days).toBe(14)
  })
})
