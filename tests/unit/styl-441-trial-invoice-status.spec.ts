import '../direct-route-test-env'
import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import {
  handleStripeBillingEvent,
  subscriptionStatusAfterSuccessfulInvoice,
} from '@/lib/billing/process-stripe-webhook'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

test.describe('STYL-441 trial invoice subscription status', () => {
  test('subscriptionStatusAfterSuccessfulInvoice maps signup invoices', () => {
    expect(
      subscriptionStatusAfterSuccessfulInvoice({
        billing_reason: 'subscription_create',
        amount_paid: 0,
        total: 0,
      }),
    ).toBe('trialing')
    expect(
      subscriptionStatusAfterSuccessfulInvoice({
        billing_reason: 'subscription_create',
        amount_paid: 999,
        total: 999,
      }),
    ).toBe('active')
    expect(
      subscriptionStatusAfterSuccessfulInvoice({
        billing_reason: 'subscription_cycle',
        amount_paid: 999,
      }),
    ).toBe('active')
  })

  test('£0 subscription_create invoice keeps tenant trialing; paid cycle sets active', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
    const email = `styl441-${stamp}@test.styleflo.ai`
    const slug = `styl441-salon-${stamp}`
    const { data: userRes } = await admin.auth.admin.createUser({
      email,
      password: 'Password123!',
      email_confirm: true,
      user_metadata: { company_name: 'STYL441 Salon', full_name: 'Pat Tester', slug },
    })
    const userId = userRes.user?.id
    expect(userId).toBeTruthy()

    const { data: profile } = await admin.from('profiles').select('tenant_id').eq('id', userId!).maybeSingle()
    const tenantId = profile?.tenant_id as string
    expect(tenantId).toBeTruthy()

    const trialEnd = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60
    const customerId = `cus_styl441_${stamp}`

    await handleStripeBillingEvent(
      {
        id: `evt_styl441_checkout_${stamp}`,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: `cs_styl441_${stamp}`,
            customer: customerId,
            customer_details: { email },
            metadata: { tenant_id: tenantId, plan_tier: 'base_tier' },
            subscription: { status: 'trialing', trial_end: trialEnd },
          },
        },
      },
      { supabaseAdmin: admin, allocateRollingCredits: async () => undefined },
    )

    const zeroTrialInvoice = await handleStripeBillingEvent(
      {
        id: `evt_styl441_invoice_trial_${stamp}`,
        type: 'invoice.payment_succeeded',
        data: {
          object: {
            id: `in_styl441_trial_${stamp}`,
            customer: customerId,
            billing_reason: 'subscription_create',
            amount_paid: 0,
            total: 0,
            subscription_details: { metadata: { tenant_id: tenantId } },
            lines: { data: [{ period: { start: trialEnd - 14 * 86400, end: trialEnd } }] },
          },
        },
      },
      { supabaseAdmin: admin, allocateRollingCredits: async () => undefined },
    )
    expect(zeroTrialInvoice.status).toBe(200)

    const { data: afterTrialInvoice } = await admin
      .from('tenants')
      .select('subscription_status, is_active')
      .eq('id', tenantId)
      .maybeSingle()
    expect(afterTrialInvoice?.subscription_status).toBe('trialing')
    expect(afterTrialInvoice?.is_active).toBe(true)

    const paidCycle = await handleStripeBillingEvent(
      {
        id: `evt_styl441_invoice_paid_${stamp}`,
        type: 'invoice.payment_succeeded',
        data: {
          object: {
            id: `in_styl441_paid_${stamp}`,
            customer: customerId,
            billing_reason: 'subscription_cycle',
            amount_paid: 999,
            total: 999,
            subscription_details: { metadata: { tenant_id: tenantId } },
            lines: { data: [{ period: { start: trialEnd, end: trialEnd + 2592000 } }] },
          },
        },
      },
      { supabaseAdmin: admin, allocateRollingCredits: async () => undefined },
    )
    expect(paidCycle.status).toBe(200)

    const { data: afterPaid } = await admin
      .from('tenants')
      .select('subscription_status')
      .eq('id', tenantId)
      .maybeSingle()
    expect(afterPaid?.subscription_status).toBe('active')

    await admin.auth.admin.deleteUser(userId!)
  })
})