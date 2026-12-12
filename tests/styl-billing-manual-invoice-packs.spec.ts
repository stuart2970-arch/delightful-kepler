import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { handleStripeBillingEvent } from '../src/lib/billing/process-stripe-webhook'
import { invoiceAddonGrantSectorTag } from '../src/lib/billing/credit-grant-keys'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const GLOBEX = '10000000-0000-0000-0000-000000000002'

test.describe('Manual pack invoices must not re-grant bolt-on allowances', () => {
  test.afterAll(async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    await admin.from('usage_ledger').delete().eq('tenant_id', GLOBEX).like('sector_tag', 'invoice_addon:%')
    await admin.from('tenant_active_addons').delete().eq('tenant_id', GLOBEX).eq('addon_catalog_id', 'landline_addon')
    await admin.from('stripe_webhook_processed_events').delete().like('event_id', 'evt_cycle_landline%')
    await admin.from('stripe_webhook_processed_events').delete().like('event_id', 'evt_%_manual%')
  })
  test('sms pack checkout plus manual invoice only adds pack texts', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const sessionId = `cs_manual_pack_sms_${Date.now()}`
    const invoiceId = `in_manual_pack_sms_${Date.now()}`
    const mobileGrantTag = invoiceAddonGrantSectorTag(invoiceId, 'mobile_addon', 'sms_messages')

    await admin.from('usage_ledger').delete().eq('tenant_id', GLOBEX).eq('sector_tag', `one_off:${sessionId}:sms_messages`)
    await admin.from('usage_ledger').delete().eq('tenant_id', GLOBEX).eq('sector_tag', mobileGrantTag)

    const { count: mobileBefore } = await admin
      .from('usage_ledger')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', GLOBEX)
      .like('sector_tag', 'invoice_addon:%:mobile_addon:sms_messages')

    const checkoutEvent = {
      id: `evt_${sessionId}_checkout`,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: sessionId,
          customer: 'cus_test_globex',
          metadata: {
            tenant_id: GLOBEX,
            addon_catalog_id: 'sms_pack_100',
            is_addon: 'true',
            is_one_off: 'true',
            category: 'sms_pack',
          },
        },
      },
    }

    const manualInvoiceEvent = {
      id: `evt_${invoiceId}_manual`,
      type: 'invoice.payment_succeeded',
      data: {
        object: {
          id: invoiceId,
          customer: 'cus_test_globex',
          billing_reason: 'manual',
          metadata: {},
          lines: { data: [] },
        },
      },
    }

    const checkoutRes = await handleStripeBillingEvent(checkoutEvent, { supabaseAdmin: admin })
    const manualRes = await handleStripeBillingEvent(manualInvoiceEvent, { supabaseAdmin: admin })
    expect(checkoutRes.status).toBe(200)
    expect(manualRes.status).toBe(200)
    expect(manualRes.body?.message).toContain('Non-subscription invoice acknowledged')

    const { data: packRow } = await admin
      .from('usage_ledger')
      .select('quantity')
      .eq('tenant_id', GLOBEX)
      .eq('sector_tag', `one_off:${sessionId}:sms_messages`)
      .maybeSingle()
    expect(packRow?.quantity).toBe(100)

    const { count: mobileAfter } = await admin
      .from('usage_ledger')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', GLOBEX)
      .like('sector_tag', 'invoice_addon:%:mobile_addon:sms_messages')
    expect(mobileAfter).toBe(mobileBefore)

    await admin.from('usage_ledger').delete().eq('tenant_id', GLOBEX).eq('sector_tag', `one_off:${sessionId}:sms_messages`)
  })

  test('subscription_cycle still grants bolt-on allowance once', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const invoiceId = `in_cycle_landline_${Date.now()}`
    const sectorTag = invoiceAddonGrantSectorTag(invoiceId, 'landline_addon', 'voice_minutes')
    await admin.from('usage_ledger').delete().eq('sector_tag', sectorTag)
    await admin.from('stripe_webhook_processed_events').delete().like('event_id', 'evt_cycle_landline%')

    await admin.from('tenant_active_addons').delete().eq('tenant_id', GLOBEX).eq('addon_catalog_id', 'landline_addon')
    const { error: addonError } = await admin.from('tenant_active_addons').insert({
      tenant_id: GLOBEX,
      addon_catalog_id: 'landline_addon',
      is_active: true,
      activated_at: new Date().toISOString(),
    })
    expect(addonError).toBeNull()

    await admin
      .from('subscription_tiers')
      .update({ stripe_price_id: 'price_styl315_foundation' })
      .in('id', ['foundation', 'base_tier'])

    const periodStart = Math.floor(Date.now() / 1000)
    const buildEvent = (suffix: string) => ({
      id: `evt_cycle_landline_${suffix}`,
      type: 'invoice.payment_succeeded',
      data: {
        object: {
          id: invoiceId,
          customer: 'cus_test_globex',
          billing_reason: 'subscription_cycle',
          subscription: 'sub_cycle_landline',
          period_start: periodStart,
          lines: {
            data: [{
              period: { start: periodStart, end: periodStart + 2592000 },
              price: { id: 'price_styl315_foundation' },
            }],
          },
          subscription_details: { metadata: { tenant_id: GLOBEX } },
        },
      },
    })

    const first = await handleStripeBillingEvent(buildEvent('one'), { supabaseAdmin: admin })
    const second = await handleStripeBillingEvent(buildEvent('two'), { supabaseAdmin: admin })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)

    const { data: rows } = await admin
      .from('usage_ledger')
      .select('id, quantity')
      .eq('tenant_id', GLOBEX)
      .eq('sector_tag', sectorTag)
    expect(rows).toHaveLength(1)
    expect(rows?.[0]?.quantity).toBeGreaterThan(0)

    await admin.from('usage_ledger').delete().eq('sector_tag', sectorTag)
    await admin.from('tenant_active_addons').delete().eq('tenant_id', GLOBEX).eq('addon_catalog_id', 'landline_addon')
    await admin.from('stripe_webhook_processed_events').delete().like('event_id', 'evt_cycle_landline%')
  })

  test('voice pack checkout plus manual invoice does not duplicate voice bolt-on grants', async () => {
    test.skip(!serviceKey, 'Requires the local Supabase service role key')

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    const sessionId = `cs_manual_pack_voice_${Date.now()}`
    const invoiceId = `in_manual_pack_voice_${Date.now()}`

    await admin.from('usage_ledger').delete().eq('tenant_id', GLOBEX).eq('sector_tag', `one_off:${sessionId}:voice_minutes`)

    const { count: landlineVoiceBefore } = await admin
      .from('usage_ledger')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', GLOBEX)
      .like('sector_tag', 'invoice_addon:%:landline_addon:voice_minutes')

    const checkoutEvent = {
      id: `evt_${sessionId}_checkout`,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: sessionId,
          customer: 'cus_test_globex',
          metadata: {
            tenant_id: GLOBEX,
            addon_catalog_id: 'voice_pack_20',
            is_addon: 'true',
            is_one_off: 'true',
            category: 'voice_pack',
          },
        },
      },
    }

    const manualInvoiceEvent = {
      id: `evt_${invoiceId}_manual`,
      type: 'invoice.payment_succeeded',
      data: {
        object: {
          id: invoiceId,
          customer: 'cus_test_globex',
          billing_reason: 'manual',
          metadata: {},
          lines: { data: [] },
        },
      },
    }

    await handleStripeBillingEvent(checkoutEvent, { supabaseAdmin: admin })
    await handleStripeBillingEvent(manualInvoiceEvent, { supabaseAdmin: admin })

    const { data: packRow } = await admin
      .from('usage_ledger')
      .select('quantity')
      .eq('tenant_id', GLOBEX)
      .eq('sector_tag', `one_off:${sessionId}:voice_minutes`)
      .maybeSingle()
    expect(packRow?.quantity).toBeGreaterThan(0)
    expect(packRow?.quantity).toBeLessThanOrEqual(30)

    const { count: landlineVoiceAfter } = await admin
      .from('usage_ledger')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', GLOBEX)
      .like('sector_tag', 'invoice_addon:%:landline_addon:voice_minutes')
    expect(landlineVoiceAfter).toBe(landlineVoiceBefore)

    await admin.from('usage_ledger').delete().eq('tenant_id', GLOBEX).eq('sector_tag', `one_off:${sessionId}:voice_minutes`)
  })
})