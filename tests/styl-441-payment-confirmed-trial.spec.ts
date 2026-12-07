import { test, expect } from '@playwright/test'
import { createTestNormalUser, type TestUserSession } from './test-auth-helper'

test.describe('STYL-441 payment-confirmed trial vs paid checkout', () => {
  let owner: TestUserSession

  test.beforeAll(async () => {
    owner = await createTestNormalUser()
  })

  test.afterAll(async () => {
    if (owner) await owner.cleanup()
  })

  test('session-details mock exposes trial fields for trial checkout', async ({ request }) => {
    const res = await request.get('/api/billing/session-details?session_id=cs_test_mock_trial', {
      headers: { Authorization: `Bearer ${owner.token}` },
    })
    expect(res.status()).toBe(200)
    const json = await res.json()
    expect(json.amount_paid).toBe(0)
    expect(json.is_trial_checkout).toBe(true)
    expect(json.subscription_status).toBe('trialing')
    expect(json.trial_end_unix).toBeGreaterThan(Math.floor(Date.now() / 1000))
    expect(json.recurring_amount).toBe(9.99)
  })

  test('trial checkout shows £0 today and does not fire Purchase', async ({ page }) => {
    const { encodeSupabaseSessionCookies, resolveSupabaseAuthStorageKey } = await import(
      './helpers/supabase-session-cookies'
    )
    const { createClient } = await import('@supabase/supabase-js')
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
    const anon = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
    const { data: login } = await anon.auth.signInWithPassword({
      email: owner.user.email,
      password: 'Password123!',
    })
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl)
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, login.session!)
    await page.context().addCookies(
      cookieHeader.split('; ').map((pair) => {
        const eq = pair.indexOf('=')
        return {
          name: pair.slice(0, eq),
          value: pair.slice(eq + 1),
          domain: 'localhost',
          path: '/',
        }
      }),
    )

    await page.addInitScript(() => {
      document.cookie = 'cookieyes-consent=action:yes,advertisement:yes; path=/'
      ;(window as any).getCkyConsent = () => ({
        categories: { advertisement: true },
      })
      ;(window as any).__fbqCalls = []
      ;(window as any).fbq = (...args: any[]) => {
        ;(window as any).__fbqCalls.push(args)
      }
    })

    await page.goto('/payment-confirmed?session_id=cs_test_mock_trial')
    await page.getByText('Free trial started').waitFor()
    await expect(page.getByText('Amount due today')).toBeVisible()
    await expect(page.getByText('£0.00 GBP')).toBeVisible()
    await expect(page.getByText('Trial active')).toBeVisible()
    await expect(page.getByText('First payment', { exact: true })).toBeVisible()
    await expect(page.getByText(/you have not been charged today/i)).toBeVisible()
    await expect(page.getByText(/A receipt has also been sent/i)).toHaveCount(0)

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls)
    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase')
    const trialCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'StartTrial')
    expect(purchaseCalls.length).toBe(0)
    expect(trialCalls.length).toBe(1)
    expect(trialCalls[0][2].currency).toBe('GBP')
    expect(trialCalls[0][2].value).toBe(0)
    expect(trialCalls[0][2].predicted_ltv).toBe(9.99)
  })

  test('paid checkout shows amount paid and fires Purchase once', async ({ page }) => {
    const { encodeSupabaseSessionCookies, resolveSupabaseAuthStorageKey } = await import(
      './helpers/supabase-session-cookies'
    )
    const { createClient } = await import('@supabase/supabase-js')
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
    const anon = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
    const { data: login } = await anon.auth.signInWithPassword({
      email: owner.user.email,
      password: 'Password123!',
    })
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl)
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, login.session!)
    await page.context().addCookies(
      cookieHeader.split('; ').map((pair) => {
        const eq = pair.indexOf('=')
        return {
          name: pair.slice(0, eq),
          value: pair.slice(eq + 1),
          domain: 'localhost',
          path: '/',
        }
      }),
    )

    await page.addInitScript(() => {
      document.cookie = 'cookieyes-consent=action:yes,advertisement:yes; path=/'
      ;(window as any).getCkyConsent = () => ({
        categories: { advertisement: true },
      })
      ;(window as any).__fbqCalls = []
      ;(window as any).fbq = (...args: any[]) => {
        ;(window as any).__fbqCalls.push(args)
      }
    })

    await page.goto('/payment-confirmed?session_id=cs_test_mock_123')
    await page.getByText('Payment confirmed').waitFor()
    await expect(page.getByText('Amount paid')).toBeVisible()
    await expect(page.getByText('£9.99 GBP')).toBeVisible()
    await expect(page.getByText(/A receipt has also been sent/i)).toBeVisible()

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls)
    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase')
    const trialCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'StartTrial')
    expect(purchaseCalls.length).toBe(1)
    expect(purchaseCalls[0][2].value).toBe(9.99)
    expect(trialCalls.length).toBe(0)
  })
})