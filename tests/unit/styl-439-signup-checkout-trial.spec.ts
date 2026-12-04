import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import {
  applyFoundationCheckoutTrial,
  buildGoogleSignupCheckoutCallbackPath,
  foundationCheckoutTrialPeriodDays,
  tenantRequiresFoundationCheckout,
} from '@/lib/billing/signup-checkout-gate'
import { handleStripeBillingEvent } from '@/lib/billing/process-stripe-webhook'

const root = process.cwd()
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!
const GLOBEX = '10000000-0000-0000-0000-000000000002'
const MIGRATION = 'supabase/migrations/20261203221500_styl439_pending_checkout_tenant_defaults.sql'

test.describe('STYL-439 pending checkout and 14-day Foundation trial', () => {
  test('migration creates pending_checkout owners and does not backfill tenants', () => {
    const sql = readFileSync(join(root, MIGRATION), 'utf8')
    expect(sql).toContain("SET DEFAULT 'pending_checkout'")
    expect(sql).toContain("'pending_checkout'")
    expect(sql).toContain('handle_new_user')
    expect(sql).not.toMatch(/UPDATE\s+(public\.)?tenants\s+SET/i)
  })

  test('register page shows an error and retry instead of a silent dashboard fallback', () => {
    const src = readFileSync(join(root, 'src/app/register/page.tsx'), 'utf8')
    expect(src).not.toMatch(/router\.push\(`\/dashboard\?plan=/)
    expect(src).toContain('Try checkout again')
    expect(src).toContain('checkout-retry')
    expect(src).toContain('We could not start checkout')
  })

  test('GET checkout does not fall back to the dashboard when Stripe returns no URL', () => {
    const src = readFileSync(join(root, 'src/app/api/billing/checkout/route.ts'), 'utf8')
    expect(src).not.toMatch(/session\.url \|\| '\/dashboard'/)
    expect(src).toContain('applyFoundationCheckoutTrial')
    expect(src).toContain('checkout_error=1')
  })

  test('Google sign-up callback routes to Foundation checkout', () => {
    const path = buildGoogleSignupCheckoutCallbackPath({ plan: 'foundation' })
    expect(path.startsWith('/auth/callback?next=')).toBe(true)
    expect(decodeURIComponent(path)).toContain('/api/billing/checkout')
    expect(decodeURIComponent(path)).toContain('plan=foundation')
  })

  test('Foundation Checkout session is a subscription with a 14-day trial and card collection', () => {
    expect(foundationCheckoutTrialPeriodDays()).toBe(14)
    const params = applyFoundationCheckoutTrial({
      subscription_data: { metadata: { plan: 'foundation' } },
    })
    expect(params.subscription_data?.trial_period_days).toBe(14)
    expect(params.payment_method_collection).toBe('always')
    expect(params.payment_method_options?.card?.request_three_d_secure).toBe('automatic')
  })

  test('zero trial days charges today and still collects a card', () => {
    const prev = process.env.NEXT_PUBLIC_FOUNDATION_TRIAL_DAYS
    try {
      process.env.NEXT_PUBLIC_FOUNDATION_TRIAL_DAYS = '0'
      expect(foundationCheckoutTrialPeriodDays()).toBeUndefined()
      const params = applyFoundationCheckoutTrial({
        subscription_data: { metadata: { plan: 'foundation' } },
      })
      expect(params.subscription_data?.trial_period_days).toBeUndefined()
      expect(params.payment_method_collection).toBe('always')
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_FOUNDATION_TRIAL_DAYS
      else process.env.NEXT_PUBLIC_FOUNDATION_TRIAL_DAYS = prev
    }
  })

  test('seed tenants stay active and are not backfilled', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data } = await admin
      .from('tenants')
      .select('subscription_status, is_active')
      .eq('id', GLOBEX)
      .maybeSingle()
    expect(data?.subscription_status).toBe('active')
    expect(data?.is_active).toBe(true)
    expect(
      tenantRequiresFoundationCheckout({
        role: 'owner',
        is_active: data?.is_active,
        subscription_status: data?.subscription_status,
      }),
    ).toBe(false)
  })

  test('handle_new_user creates pending_checkout and checkout webhooks move the tenant to trialing', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
    const email = `styl439-${stamp}@test.styleflo.ai`
    const slug = `styl439-salon-${stamp}`
    const { data: userRes, error: userErr } = await admin.auth.admin.createUser({
      email,
      password: 'Password123!',
      email_confirm: true,
      user_metadata: { company_name: 'STYL439 Salon', full_name: 'Pat Tester', slug },
    })
    expect(userErr).toBeFalsy()
    const userId = userRes.user?.id
    expect(userId).toBeTruthy()

    const { data: profile } = await admin.from('profiles').select('tenant_id').eq('id', userId!).maybeSingle()
    const tenantId = profile?.tenant_id as string
    expect(tenantId).toBeTruthy()

    const { data: created } = await admin
      .from('tenants')
      .select('is_active, subscription_status, trial_ends_at, stripe_customer_id')
      .eq('id', tenantId)
      .maybeSingle()
    expect(created?.is_active).toBe(false)
    expect(created?.subscription_status).toBe('pending_checkout')
    expect(created?.trial_ends_at).toBeFalsy()
    expect(created?.stripe_customer_id).toBeFalsy()

    const trialEnd = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60
    const checkout = await handleStripeBillingEvent(
      {
        id: `evt_styl439_checkout_${stamp}`,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: `cs_styl439_${stamp}`,
            customer: `cus_styl439_${stamp}`,
            customer_details: { email },
            metadata: { tenant_id: tenantId, plan_tier: 'base_tier' },
            subscription: { status: 'trialing', trial_end: trialEnd },
          },
        },
      },
      {
        supabaseAdmin: admin,
        allocateRollingCredits: async () => undefined,
      },
    )
    expect(checkout.status).toBe(200)

    const { data: afterCheckout } = await admin
      .from('tenants')
      .select('is_active, subscription_status, trial_ends_at, stripe_customer_id')
      .eq('id', tenantId)
      .maybeSingle()
    expect(afterCheckout?.subscription_status).toBe('trialing')
    expect(afterCheckout?.is_active).toBe(true)
    expect(afterCheckout?.stripe_customer_id).toBe(`cus_styl439_${stamp}`)
    expect(afterCheckout?.trial_ends_at).toBeTruthy()
    const trialMs = new Date(afterCheckout!.trial_ends_at as string).getTime() - Date.now()
    expect(trialMs).toBeGreaterThan(13 * 24 * 60 * 60 * 1000)
    expect(trialMs).toBeLessThan(15 * 24 * 60 * 60 * 1000)

    await admin.from('tenants').update({
      is_active: false,
      subscription_status: 'pending_checkout',
      trial_ends_at: null,
      stripe_customer_id: null,
    }).eq('id', tenantId)

    const createdEvent = await handleStripeBillingEvent(
      {
        id: `evt_styl439_sub_${stamp}`,
        type: 'customer.subscription.created',
        data: {
          object: {
            id: `sub_styl439_${stamp}`,
            customer: `cus_styl439_sub_${stamp}`,
            status: 'trialing',
            trial_end: trialEnd,
            metadata: { tenant_id: tenantId, plan_tier: 'base_tier' },
          },
        },
      },
      {
        supabaseAdmin: admin,
        allocateRollingCredits: async () => undefined,
      },
    )
    expect(createdEvent.status).toBe(200)
    expect(createdEvent.body.subscription_status).toBe('trialing')

    const { data: afterSub } = await admin
      .from('tenants')
      .select('is_active, subscription_status, trial_ends_at, stripe_customer_id')
      .eq('id', tenantId)
      .maybeSingle()
    expect(afterSub?.subscription_status).toBe('trialing')
    expect(afterSub?.is_active).toBe(true)
    expect(afterSub?.trial_ends_at).toBeTruthy()
    expect(afterSub?.stripe_customer_id).toBe(`cus_styl439_sub_${stamp}`)

    await admin.auth.admin.deleteUser(userId!)
  })
})
