import { test, expect } from '@playwright/test'
import { loginAuthContinuationPath } from '@/lib/auth/login-continuation'
import {
  buildEmailSignupRedirectUrl,
  buildPasswordRecoveryRedirectUrl,
  buildTokenHashConfirmUrl,
  resolveAuthCallbackNext,
} from '@/lib/auth/email-confirmation-redirect'
import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'
import { resolvePlanCheckoutUrls } from '@/lib/billing/checkout-return-url'
import { embedAwarePublicPath } from '@/lib/env/embed-parent'
import { resolveSafeSfPathRedirect } from '@/lib/env/sf-path'
import { publicAppPath } from '@/lib/env/public-app-url'

const parentEnv = {
  NODE_ENV: 'production',
  NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
  NEXT_PUBLIC_EMBED_PARENT_URL: 'https://styleflo.ai',
  NEXT_PUBLIC_EMBED_EMAIL_VIA_PARENT: 'true',
}

test.describe('sf_path and login next', () => {
  test('a safe sf_path is applied and code, token_hash, and next are kept', () => {
    const params = new URLSearchParams(
      'sf_path=%2Fsettings&code=abc&token_hash=th&next=%2Fdashboard',
    )
    const target = resolveSafeSfPathRedirect(params)
    expect(target).toBeTruthy()
    const url = new URL(target || '/', 'http://embed.local')
    expect(url.pathname).toBe('/settings')
    expect(url.searchParams.get('code')).toBe('abc')
    expect(url.searchParams.get('token_hash')).toBe('th')
    expect(url.searchParams.get('next')).toBe('/dashboard')
  })

  test('unsafe sf_path values are rejected', () => {
    expect(resolveSafeSfPathRedirect(new URLSearchParams('sf_path=https://evil.example'))).toBeNull()
    expect(resolveSafeSfPathRedirect(new URLSearchParams('sf_path=//evil.example'))).toBeNull()
    expect(resolveSafeSfPathRedirect(new URLSearchParams('sf_path=/%2f%2fevil.example'))).toBeNull()
    expect(resolveSafeSfPathRedirect(new URLSearchParams('sf_path=/'))).toBeNull()
  })

  test('an unsafe next is dropped and the deep link still applies', () => {
    const params = new URLSearchParams(
      `sf_path=%2Fsettings&next=${encodeURIComponent('https://evil.example/phish')}`,
    )
    const target = resolveSafeSfPathRedirect(params) || ''
    expect(target.startsWith('/settings')).toBe(true)
    expect(target).not.toContain('evil.example')
  })

  test('login code continuation keeps a safe checkout next and drops an off-site next', () => {
    const checkout = '/api/billing/checkout?plan=foundation'
    const kept = loginAuthContinuationPath(`?code=abc&next=${encodeURIComponent(checkout)}`)
    expect(kept?.startsWith('/auth/callback?')).toBe(true)
    expect(kept).toContain('code=abc')
    expect(decodeURIComponent(kept || '')).toContain(checkout)
    expect(isSafeRelativeAppPath(kept)).toBe(true)

    const dropped = loginAuthContinuationPath(
      `?code=abc&next=${encodeURIComponent('https://evil.example/phish')}`,
    )
    expect(dropped).toContain('code=abc')
    expect(dropped).not.toContain('next=')
    expect(dropped).not.toContain('evil.example')
  })

  test('auth callback next must be a safe relative path', () => {
    expect(resolveAuthCallbackNext({
      requestedNext: 'https://evil.example/phish',
      type: null,
      userMetadata: null,
    })).toBe('/dashboard')
    expect(resolveAuthCallbackNext({
      requestedNext: '//evil.example',
      type: null,
      userMetadata: null,
    })).toBe('/dashboard')
    expect(resolveAuthCallbackNext({
      requestedNext: '/\\evil.example',
      type: 'signup',
      userMetadata: { selected_plan: 'foundation' },
    })).toContain('/api/billing/checkout')

    const checkout = '/api/billing/checkout?plan=foundation&return_url=%2Fpayment-confirmed'
    expect(resolveAuthCallbackNext({
      requestedNext: checkout,
      type: 'signup',
      userMetadata: null,
    })).toBe(checkout)
    expect(isSafeRelativeAppPath(checkout)).toBe(true)
  })
})

test.describe('embed email links stay on the WordPress shell', () => {
  test('confirm, magic-link, reset, and token_hash use styleflo.ai/app/?sf_path=', () => {
    expect(embedAwarePublicPath('/login', parentEnv)).toBe(
      'https://styleflo.ai/app/?sf_path=%2Flogin',
    )
    const confirm = buildEmailSignupRedirectUrl(
      '/api/billing/checkout?plan=foundation&return_url=%2Fpayment-confirmed',
      parentEnv,
    )
    expect(confirm.startsWith('https://styleflo.ai/app/?')).toBe(true)
    expect(confirm).toContain('sf_path=%2Fauth%2Fcallback')
    expect(confirm).toContain('plan%3Dfoundation')

    const tokenHash = buildTokenHashConfirmUrl(
      'signup',
      '/api/billing/checkout?plan=foundation',
      parentEnv,
    )
    expect(tokenHash.startsWith('https://styleflo.ai/app/?')).toBe(true)
    expect(tokenHash).toContain('sf_path=%2Fauth%2Fconfirm')
    expect(tokenHash).toContain('type=signup')

    const reset = buildPasswordRecoveryRedirectUrl(parentEnv)
    expect(reset.startsWith('https://styleflo.ai/app/?')).toBe(true)
    expect(reset).toContain('sf_path=%2Flogin')
    expect(reset).toContain('type=recovery')

    expect(publicAppPath('/login', parentEnv)).toBe('https://app.styleflo.ai/login')
    expect(publicAppPath('/dashboard', parentEnv)).not.toContain('/app/')
  })

  test('flag off keeps emailed links on the app origin', () => {
    const env = { NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai', NODE_ENV: 'production' }
    expect(embedAwarePublicPath('/login', env)).toBe('https://app.styleflo.ai/login')
    expect(buildPasswordRecoveryRedirectUrl(env)).toBe('https://app.styleflo.ai/login?type=recovery')
  })
})

test.describe('Stripe cancel stays on the WordPress shell', () => {
  test('a styleflo.ai/app payment return is not rewritten to the app host', () => {
    const urls = resolvePlanCheckoutUrls(
      'https://styleflo.ai/app/?sf_path=/payment-confirmed',
      {
        NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
        NEXT_PUBLIC_EMBED_PARENT_URL: 'https://styleflo.ai',
        NODE_ENV: 'production',
      },
    )
    expect(urls.successUrl).toContain('https://styleflo.ai/app/')
    expect(urls.successUrl).toContain('payment-confirmed')
    expect(urls.cancelUrl).toContain('https://styleflo.ai/app/')
    expect(urls.cancelUrl).toContain('sf_path=%2Fregister')
    expect(urls.cancelUrl).not.toContain('app.styleflo.ai')
    expect(urls.successUrl).not.toContain('app.styleflo.ai')
  })

  test('without a parent return, cancel still uses the app register path', () => {
    const urls = resolvePlanCheckoutUrls(null, {
      NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
      NODE_ENV: 'production',
    })
    expect(urls.successUrl).toBe('https://app.styleflo.ai/payment-confirmed')
    expect(urls.cancelUrl).toBe('https://app.styleflo.ai/register')
  })
})
