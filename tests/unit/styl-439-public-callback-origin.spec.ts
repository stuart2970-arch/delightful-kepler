import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildEmailSignupRedirectUrl,
} from '@/lib/auth/email-confirmation-redirect'
import {
  isUsablePublicAppOrigin,
  publicAppPath,
  resolveServerPublicAppOrigin,
} from '@/lib/env/public-app-url'

const root = process.cwd()

test.describe('STYL-439 public origin for email confirm and auth callback', () => {
  test('production never uses 0.0.0.0 or localhost as the public origin', () => {
    const prodLoopback = {
      NODE_ENV: 'production',
      NEXT_PUBLIC_APP_URL: 'http://0.0.0.0:8080',
      NEXT_PUBLIC_SITE_URL: 'http://localhost:8080',
      APP_URL: 'http://127.0.0.1:8080',
    }
    expect(isUsablePublicAppOrigin('http://0.0.0.0:8080', prodLoopback)).toBe(false)
    expect(isUsablePublicAppOrigin('http://localhost:3000', prodLoopback)).toBe(false)
    expect(resolveServerPublicAppOrigin(prodLoopback)).toBe('https://app.styleflo.ai')
    expect(
      buildEmailSignupRedirectUrl('/api/billing/checkout?plan=foundation', prodLoopback),
    ).toMatch(/^https:\/\/app\.styleflo\.ai\/auth\/callback\?/)
    expect(publicAppPath('/login?error=auth_callback_failed', prodLoopback)).toBe(
      'https://app.styleflo.ai/login?error=auth_callback_failed',
    )
  })

  test('configured public URL wins over a loopback bind address', () => {
    expect(
      resolveServerPublicAppOrigin({
        NODE_ENV: 'production',
        NEXT_PUBLIC_APP_URL: 'https://app.styleflo.ai',
        APP_URL: 'http://0.0.0.0:8080',
      }),
    ).toBe('https://app.styleflo.ai')
    expect(
      isUsablePublicAppOrigin('https://app.styleflo.ai', { NODE_ENV: 'production' }),
    ).toBe(true)
  })

  test('local and Playwright still allow localhost origins', () => {
    expect(
      resolveServerPublicAppOrigin({
        NEXT_PUBLIC_APP_URL: 'http://localhost:3001',
        PLAYWRIGHT_TEST: 'true',
        NODE_ENV: 'production',
      }),
    ).toBe('http://localhost:3001')
    expect(
      isUsablePublicAppOrigin('http://localhost:3001', {
        PLAYWRIGHT_TEST: 'true',
        NODE_ENV: 'production',
      }),
    ).toBe(true)
  })

  test('server production rejects localhost env URLs while 0.0.0.0 is never usable', () => {
    expect(isUsablePublicAppOrigin('http://0.0.0.0:8080', { NODE_ENV: 'development' })).toBe(false)
    expect(
      isUsablePublicAppOrigin('http://localhost:3001', { NODE_ENV: 'production' }),
    ).toBe(false)
  })

  test('callback, register, proxy, and magic-link do not derive origin from the request host', () => {
    const callback = readFileSync(join(root, 'src/app/auth/callback/route.ts'), 'utf8')
    expect(callback).toContain('publicAppPath')
    expect(callback).not.toContain('requestUrl.origin')
    expect(callback).not.toContain('request.nextUrl.origin')

    const register = readFileSync(join(root, 'src/app/register/page.tsx'), 'utf8')
    expect(register).toContain('buildEmailSignupRedirectUrl')
    expect(register).toContain('emailRedirectTo: redirectUrl')

    const proxy = readFileSync(join(root, 'src/proxy.ts'), 'utf8')
    expect(proxy).toContain('publicAppPath(checkoutPath)')
    expect(proxy).not.toMatch(/new URL\(checkoutPath,\s*request\.nextUrl\.origin\)/)

    const magicLink = readFileSync(join(root, 'src/app/api/auth/magic-link/route.ts'), 'utf8')
    expect(magicLink).toContain('embedAwarePublicPath')
    expect(magicLink).not.toContain('request.url')
  })

  test('auth callback with a container Host header redirects to the public login URL', async ({ request }) => {
    const res = await request.get('/auth/callback?error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired', {
      maxRedirects: 0,
      headers: { host: '0.0.0.0:8080' },
    })
    expect(res.status()).toBeGreaterThanOrEqual(300)
    expect(res.status()).toBeLessThan(400)
    const location = res.headers()['location'] || ''
    expect(location).not.toMatch(/0\.0\.0\.0/)
    expect(location).toMatch(/\/login/)
    expect(location).toMatch(/expired|request a new email/i)
  })

  test('auth callback without a code does not fall back to the request origin', async ({ request }) => {
    const res = await request.get('/auth/callback', {
      maxRedirects: 0,
      headers: { host: '0.0.0.0:8080' },
    })
    const location = res.headers()['location'] || ''
    expect(location).not.toMatch(/0\.0\.0\.0/)
    expect(location).toMatch(/\/login/)
  })
})
