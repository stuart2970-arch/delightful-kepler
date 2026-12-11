import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { handleStripeBillingEvent } from '../src/lib/billing/process-stripe-webhook';
import {
  dueFailedPaymentTransitions,
  FAILED_PAYMENT_DAY_MS,
} from '../src/lib/billing/failed-payment/evaluate';
import {
  isTrialEndFoundationPaymentFailure,
  invoiceAmountDuePence,
} from '../src/lib/billing/failed-payment/trial-end-failure';
import type { FailedPaymentTransitionEvent } from '../src/lib/billing/failed-payment/hook';
import {
  createFailedPaymentStripeClient,
  type FailedPaymentStripeGateway,
} from '../src/lib/billing/failed-payment/stripe-client';
import { setFailedPaymentStripeClientForTests } from '../src/lib/billing/failed-payment/stripe-client';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const TENANT_TRIAL = '45100000-0000-4000-8000-000000000451';
const TENANT_RENEWAL = '45100000-0000-4000-8000-000000000452';
const TENANT_PAUSE = '45100000-0000-4000-8000-000000000453';
const DAY = FAILED_PAYMENT_DAY_MS;

function adminClient(): SupabaseClient {
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function trackingStripe() {
  const cancel: string[] = [];
  const writeOff: string[] = [];
  const gateway: FailedPaymentStripeGateway = {
    subscriptions: {
      async retrieve() {
        return { items: { data: [{ price: { recurring: { interval: 'month', interval_count: 1 } } }] } };
      },
      async update() {
        return {};
      },
      async cancel(id) {
        cancel.push(id);
        return {};
      },
    },
    invoices: {
      async markUncollectible(id) {
        writeOff.push(id);
        return {};
      },
    },
  };
  return { client: createFailedPaymentStripeClient(gateway), cancel, writeOff };
}

async function ensureTenant(admin: SupabaseClient, id: string, extra: Record<string, unknown> = {}) {
  const { data } = await admin.from('tenants').select('id').eq('id', id).maybeSingle();
  if (!data) {
    const { error } = await admin.from('tenants').insert({
      id,
      tenant_id: id,
      company_name: 'Trial End Test',
      slug: `trial-end-${id.replace(/-/g, '').slice(-12)}`,
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'trialing',
      trial_ends_at: new Date('2026-03-15T00:00:00.000Z').toISOString(),
      ...extra,
    });
    if (error) throw new Error(error.message);
  }
}

async function cleanupTenant(admin: SupabaseClient, tenantId: string) {
  await admin.from('account_closures').delete().eq('tenant_id', tenantId);
  const { data: caseRows } = await admin.from('failed_payment_cases').select('id').eq('tenant_id', tenantId);
  const caseIds = (caseRows || []).map((r) => r.id);
  if (caseIds.length > 0) {
    await admin.from('failed_payment_transitions').delete().in('case_id', caseIds);
  }
  await admin.from('failed_payment_cases').delete().eq('tenant_id', tenantId);
  await admin.from('tenant_active_addons').delete().eq('tenant_id', tenantId);
  await admin.from('usage_ledger').delete().eq('tenant_id', tenantId);
  await admin.from('stripe_webhook_processed_events').delete().like('event_id', 'evt_styl460%');
  await admin
    .from('tenants')
    .update({
      is_active: true,
      subscription_status: 'active',
      trial_ends_at: null,
      twilio_shadow_number: null,
      has_landline: false,
    })
    .eq('id', tenantId);
}

test.describe('STYL-460 trial-end payment failure detection', () => {
  test('flags first post-trial cycle invoice before any plan_voice grant', () => {
    const trialEnd = '2026-03-15T00:00:00.000Z';
    const failureAt = new Date('2026-03-15T09:00:00.000Z');
    expect(
      isTrialEndFoundationPaymentFailure({
        invoice: { billing_reason: 'subscription_cycle', amount_due: 2900 },
        tenant: { subscription_status: 'trialing', trial_ends_at: trialEnd },
        failureAt,
        hasPaidFoundationCycleGrant: false,
      }),
    ).toBe(true);
    expect(invoiceAmountDuePence({ amount_due: 0, total: 1900 })).toBe(1900);
  });

  test('does not treat a renewal failure as trial-end when a plan_voice grant exists', () => {
    const failureAt = new Date('2026-04-15T09:00:00.000Z');
    expect(
      isTrialEndFoundationPaymentFailure({
        invoice: { billing_reason: 'subscription_cycle', amount_due: 2900 },
        tenant: { subscription_status: 'past_due', trial_ends_at: '2026-03-15T00:00:00.000Z' },
        failureAt,
        hasPaidFoundationCycleGrant: true,
      }),
    ).toBe(false);
  });
});

test.afterAll(async () => {
  if (!serviceKey) return;
  const admin = adminClient();
  await cleanupTenant(admin, TENANT_TRIAL);
  await cleanupTenant(admin, TENANT_RENEWAL);
  await cleanupTenant(admin, TENANT_PAUSE);
});

test.describe('STYL-460 trial-end payment failure webhook', () => {
  test.beforeAll(async () => {
    if (!serviceKey) throw new Error('Local Supabase service role key is required');
    process.env.FAILED_PAYMENT_FLOW_ENABLED = 'true';
    process.env.PLAYWRIGHT_TEST = 'true';
    const admin = adminClient();
    await ensureTenant(admin, TENANT_TRIAL);
    await ensureTenant(admin, TENANT_RENEWAL, {
      subscription_status: 'active',
      trial_ends_at: '2026-01-15T00:00:00.000Z',
    });
    await ensureTenant(admin, TENANT_PAUSE);
  });

  test.beforeEach(async () => {
    const admin = adminClient();
    await ensureTenant(admin, TENANT_TRIAL);
    await ensureTenant(admin, TENANT_RENEWAL, {
      subscription_status: 'active',
      trial_ends_at: '2026-01-15T00:00:00.000Z',
      twilio_shadow_number: null,
    });
    await cleanupTenant(admin, TENANT_TRIAL);
    await cleanupTenant(admin, TENANT_RENEWAL);
    await admin
      .from('tenants')
      .update({
        is_active: true,
        subscription_status: 'trialing',
        trial_ends_at: '2026-03-15T00:00:00.000Z',
        twilio_shadow_number: '+441234560451',
      })
      .eq('id', TENANT_TRIAL);
    await admin
      .from('tenants')
      .update({
        is_active: true,
        subscription_status: 'active',
        trial_ends_at: '2026-01-15T00:00:00.000Z',
      })
      .eq('id', TENANT_RENEWAL);
    await admin.from('usage_ledger').insert({
      tenant_id: TENANT_RENEWAL,
      feature_id: 'voice_minutes',
      usage_type: 'allocation',
      quantity: 100,
      sector_tag: 'plan_voice:in_renewal_only',
      recorded_at: new Date().toISOString(),
    });
  });

  test('closes immediately, writes off the invoice, and opens closure without dunning', async () => {
    const admin = adminClient();
    const { client, cancel, writeOff } = trackingStripe();
    setFailedPaymentStripeClientForTests(client);

    await admin.from('tenant_active_addons').insert({
      tenant_id: TENANT_TRIAL,
      addon_catalog_id: 'landline_addon',
      feature_id: 'telephone_number',
      quantity: 1,
      is_active: true,
      subscription_status: 'active',
      stripe_subscription_id: 'sub_styl460_bolton',
    });

    const hooks: FailedPaymentTransitionEvent[] = [];
    const invoiceId = 'in_styl460_trial_end';
    const failedAt = new Date('2026-03-15T09:00:00.000Z');
    const response = await handleStripeBillingEvent(
      {
        id: 'evt_styl460_trial_end',
        type: 'invoice.payment_failed',
        created: Math.floor(failedAt.getTime() / 1000),
        data: {
          object: {
            id: invoiceId,
            billing_reason: 'subscription_cycle',
            amount_due: 2900,
            customer: 'cus_styl460',
            subscription: 'sub_styl460_foundation',
            subscription_details: { metadata: { tenant_id: TENANT_TRIAL } },
          },
        },
      },
      { supabaseAdmin: admin, onFailedPaymentTransition: async (event) => { hooks.push(event); } },
    );

    expect(response.status).toBe(200);
    expect(cancel).toContain('sub_styl460_bolton');
    expect(cancel).toContain('sub_styl460_foundation');
    expect(writeOff).toEqual([invoiceId]);
    expect(hooks.map((h) => h.kind)).toEqual(['cancel', 'write_off']);

    const { data: tenant } = await admin
      .from('tenants')
      .select('subscription_status, is_active')
      .eq('id', TENANT_TRIAL)
      .single();
    expect(tenant?.subscription_status).toBe('cancelled');
    expect(tenant?.is_active).toBe(false);

    const { data: cases } = await admin
      .from('failed_payment_cases')
      .select('status, cancelled_at, written_off_invoice_id, paused_at')
      .eq('stripe_invoice_id', invoiceId);
    expect(cases?.[0]?.status).toBe('cancelled');
    expect(cases?.[0]?.cancelled_at).toBeTruthy();
    expect(cases?.[0]?.written_off_invoice_id).toBe(invoiceId);
    expect(cases?.[0]?.paused_at).toBeNull();

    const { data: closures } = await admin
      .from('account_closures')
      .select('reason, number_state, shadow_number')
      .eq('tenant_id', TENANT_TRIAL);
    expect(closures).toHaveLength(1);
    expect(closures?.[0]?.reason).toBe('failed_payment');
    expect(closures?.[0]?.number_state).toBe('held');
    expect(closures?.[0]?.shadow_number).toBe('+441234560451');

    const day7 = new Date(failedAt.getTime() + 7 * DAY);
    expect(dueFailedPaymentTransitions({
      status: 'cancelled',
      firstFailedAt: failedAt.toISOString(),
      pausedAt: null,
      restartedAt: null,
      cancelledAt: cases?.[0]?.cancelled_at ?? failedAt.toISOString(),
      writtenOffInvoiceId: invoiceId,
      paidAt: null,
    }, day7)).toEqual([]);
  });

  test('renewal failure still enters normal past_due dunning', async () => {
    const admin = adminClient();
    const { client } = trackingStripe();
      setFailedPaymentStripeClientForTests(client);
    const invoiceId = 'in_styl460_renewal';
    const failedAt = new Date();

    const response = await handleStripeBillingEvent(
      {
        id: 'evt_styl460_renewal',
        type: 'invoice.payment_failed',
        created: Math.floor(failedAt.getTime() / 1000),
        data: {
          object: {
            id: invoiceId,
            billing_reason: 'subscription_cycle',
            amount_due: 2900,
            subscription: 'sub_styl460_renewal',
            subscription_details: { metadata: { tenant_id: TENANT_RENEWAL } },
          },
        },
      },
      { supabaseAdmin: admin },
    );

    expect(response.body.message).toContain('past_due');
    const { data: tenant } = await admin
      .from('tenants')
      .select('subscription_status, is_active')
      .eq('id', TENANT_RENEWAL)
      .single();
    expect(tenant?.subscription_status).toBe('past_due');
    expect(tenant?.is_active).toBe(true);
    const { count } = await admin
      .from('account_closures')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', TENANT_RENEWAL);
    expect(count).toBe(0);
  });
});

test.describe('STYL-460 bolt-on failure during Foundation pause', () => {
  test.beforeAll(async () => {
    if (!serviceKey) throw new Error('Local Supabase service role key is required');
    process.env.FAILED_PAYMENT_FLOW_ENABLED = 'true';
    const admin = adminClient();
    await ensureTenant(admin, TENANT_PAUSE, {
      subscription_status: 'paused',
      is_active: false,
      trial_ends_at: '2026-01-01T00:00:00.000Z',
      twilio_shadow_number: '+441234560453',
      twilio_mobile_number: null,
    });
  });

  test.beforeEach(async () => {
    process.env.FAILED_PAYMENT_FLOW_ENABLED = 'true';
    const admin = adminClient();
    await ensureTenant(admin, TENANT_PAUSE, {
      subscription_status: 'paused',
      is_active: false,
      trial_ends_at: '2026-01-01T00:00:00.000Z',
      twilio_shadow_number: '+441234560453',
    });
    await admin.from('account_closures').delete().eq('tenant_id', TENANT_PAUSE);
    await admin.from('tenant_active_addons').delete().eq('tenant_id', TENANT_PAUSE);
    const { error: addonError } = await admin.from('tenant_active_addons').insert({
      tenant_id: TENANT_PAUSE,
      addon_catalog_id: 'landline_addon',
      feature_id: 'telephone_number',
      quantity: 1,
      is_active: true,
      subscription_status: 'active',
      stripe_subscription_id: 'sub_styl460_landline',
    });
    expect(addonError).toBeNull();
    await admin
      .from('tenants')
      .update({
        subscription_status: 'paused',
        is_active: false,
        twilio_shadow_number: '+441234560453',
        has_landline: true,
      })
      .eq('id', TENANT_PAUSE);
  });

  test('bolt-on payment_failed only marks the bolt-on past_due and does not release numbers', async () => {
    const admin = adminClient();
    await handleStripeBillingEvent(
      {
        id: 'evt_styl460_addon_fail',
        type: 'invoice.payment_failed',
        data: {
          object: {
            id: 'in_styl460_addon',
            subscription: 'sub_styl460_landline',
            metadata: {
              tenant_id: TENANT_PAUSE,
              is_addon: 'true',
              addon_catalog_id: 'landline_addon',
            },
          },
        },
      },
      { supabaseAdmin: admin },
    );

    const { data: addon } = await admin
      .from('tenant_active_addons')
      .select('subscription_status, is_active')
      .eq('tenant_id', TENANT_PAUSE)
      .single();
    expect(addon?.subscription_status).toBe('past_due');
    expect(addon?.is_active).toBe(true);

    const { data: tenant } = await admin
      .from('tenants')
      .select('twilio_shadow_number, subscription_status')
      .eq('id', TENANT_PAUSE)
      .single();
    expect(tenant?.twilio_shadow_number).toBe('+441234560453');
    expect(tenant?.subscription_status).toBe('paused');

    const { count: closureCount } = await admin
      .from('account_closures')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', TENANT_PAUSE);
    expect(closureCount).toBe(0);
  });

  test('bolt-on subscription.deleted deactivates the bolt-on but does not open closure or clear the number column', async () => {
    const admin = adminClient();
    const failedAt = new Date('2026-03-01T00:00:00.000Z');
    await admin.from('failed_payment_cases').insert({
      tenant_id: TENANT_PAUSE,
      stripe_invoice_id: 'in_styl460_pause',
      stripe_subscription_id: 'sub_styl460_foundation',
      first_failed_at: failedAt.toISOString(),
      status: 'paused',
      paused_at: new Date(failedAt.getTime() + 7 * DAY).toISOString(),
    });

    await handleStripeBillingEvent(
      {
        id: 'evt_styl460_addon_deleted',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_styl460_landline',
            metadata: {
              tenant_id: TENANT_PAUSE,
              is_addon: 'true',
              addon_catalog_id: 'landline_addon',
            },
          },
        },
      },
      { supabaseAdmin: admin },
    );

    const { data: addon } = await admin
      .from('tenant_active_addons')
      .select('is_active, subscription_status')
      .eq('tenant_id', TENANT_PAUSE)
      .single();
    expect(addon?.is_active).toBe(false);
    expect(addon?.subscription_status).toBe('cancelled');

    const { data: tenant } = await admin
      .from('tenants')
      .select('twilio_shadow_number')
      .eq('id', TENANT_PAUSE)
      .single();
    expect(tenant?.twilio_shadow_number).toBe('+441234560453');

    const { count: closureCount } = await admin
      .from('account_closures')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', TENANT_PAUSE);
    expect(closureCount).toBe(0);
  });
});