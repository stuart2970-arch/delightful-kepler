import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  computeKnowledgeItemsLimit,
  knowledgeItemsTotal,
} from '../../src/lib/billing/bolt-on';
import { getTenantEffectiveLimit } from '../../src/lib/entitlements';
import { handleStripeBillingEvent } from '../../src/lib/billing/process-stripe-webhook';

const root = join(__dirname, '../..');
const TENANT_ID = '10000000-0000-0000-0000-000000000002';
const DATA_PACK_ID = 'data_pack_500';
const SUB_ID = 'sub_styl435_pack';
const SI_ID = 'si_styl435_pack';

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321',
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

function checkoutDataPackEvent(subscription: string | null) {
  return {
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_styl435_data_pack',
        subscription,
        metadata: {
          tenant_id: TENANT_ID,
          addon_catalog_id: DATA_PACK_ID,
          is_addon: 'true',
        },
      },
    },
  };
}

function subscriptionUpdatedEvent() {
  return {
    type: 'customer.subscription.updated',
    data: {
      object: {
        id: SUB_ID,
        status: 'active',
        metadata: {
          tenant_id: TENANT_ID,
          addon_catalog_id: DATA_PACK_ID,
          is_addon: 'true',
        },
        items: { data: [{ id: SI_ID, price: { unit_amount: 499 } }] },
      },
    },
  };
}

test.describe('STYL-435 migration shape', () => {
  test('partial unique indexes and subscription dedupe logic are present', () => {
    const sql = readFileSync(
      join(root, 'supabase/migrations/20261130120000_styl435_extra_knowledge_dedupe.sql'),
      'utf8',
    );
    expect(sql).toContain('styl435_guard_extra_knowledge_duplicates');
    expect(sql).toContain('tenant_active_addons_data_pack_subscription_uidx');
    expect(sql).toContain('tenant_active_addons_data_pack_subscription_item_uidx');
    expect(sql).toContain('stripe_subscription_id = p_stripe_subscription_id');
    expect(sql).not.toContain('DELETE FROM');
  });
});

test.describe('STYL-435 knowledge limits', () => {
  test('override plus pack uses computeKnowledgeItemsLimit', () => {
    expect(
      computeKnowledgeItemsLimit({
        overrideLimit: 50,
        hasKnowledgeOverride: true,
        entitlements: [{ feature_id: 'knowledge_data_chunks', limit_value: 500 }],
        addons: [{ category: 'data_pack', addon_catalog_id: DATA_PACK_ID, included_data_chunks: 500, is_active: true }],
      }),
    ).toBe(550);
  });

  test('no override plus pack equals 1000', () => {
    expect(
      knowledgeItemsTotal({
        entitlements: [{ feature_id: 'knowledge_data_chunks', limit_value: 500 }],
        addons: [{ category: 'data_pack', addon_catalog_id: DATA_PACK_ID, included_data_chunks: 500, is_active: true }],
      }),
    ).toBe(1000);
  });

  test('null tier limit stays unlimited with packs', () => {
    expect(
      computeKnowledgeItemsLimit({
        entitlements: [{ feature_id: 'knowledge_data_chunks', limit_value: null }],
        addons: [{ category: 'data_pack', addon_catalog_id: DATA_PACK_ID, included_data_chunks: 500, is_active: true }],
      }),
    ).toBeNull();
  });

  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires local Supabase');

  test('getTenantEffectiveLimit matches billing total for override tenant', async () => {
    await admin.from('tenant_active_addons').delete().eq('tenant_id', TENANT_ID).eq('addon_catalog_id', DATA_PACK_ID);
    const { error: upsertErr } = await admin.from('tenant_feature_overrides').upsert(
      {
        tenant_id: TENANT_ID,
        feature_id: 'knowledge_data_chunks',
        override_limit_value: 50,
        reason: 'styl-435-test',
      },
      { onConflict: 'tenant_id,feature_id' },
    );
    expect(upsertErr).toBeNull();

  const { data: insertRow } = await admin.from('tenant_active_addons').insert({
      tenant_id: TENANT_ID,
      addon_catalog_id: DATA_PACK_ID,
      feature_id: 'data_chunks_addon',
      quantity: 1,
      is_active: true,
      subscription_status: 'active',
      stripe_subscription_id: 'sub_styl435_billing_match',
      stripe_subscription_item_id: 'si_styl435_billing_match',
    }).select('id, addon_catalog (category, included_data_chunks)').single();

    expect(insertRow?.id).toBeTruthy();

    const limit = await getTenantEffectiveLimit(TENANT_ID, 'knowledge_data_chunks');
    const billing = computeKnowledgeItemsLimit({
      overrideLimit: 50,
      hasKnowledgeOverride: true,
      entitlements: [{ feature_id: 'knowledge_data_chunks', limit_value: 500 }],
      addons: [
        {
          category: 'data_pack',
          addon_catalog_id: DATA_PACK_ID,
          included_data_chunks: 500,
          is_active: true,
        },
      ],
    });
    expect(limit).toBe(billing);
    expect(limit).toBe(550);

    await admin.from('tenant_active_addons').delete().eq('tenant_id', TENANT_ID).eq('addon_catalog_id', DATA_PACK_ID);
    await admin.from('tenant_feature_overrides').delete().eq('tenant_id', TENANT_ID).eq('reason', 'styl-435-test');
  });
});

test.describe('STYL-435 Extra Knowledge activation event order', () => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires local Supabase');

  test.afterEach(async () => {
    await admin.from('tenant_active_addons').delete().eq('tenant_id', TENANT_ID).eq('addon_catalog_id', DATA_PACK_ID);
  });

  async function runPair(order: 'checkout-first' | 'subscription-first', repeat = false) {
    const events =
      order === 'checkout-first'
        ? [checkoutDataPackEvent(SUB_ID), subscriptionUpdatedEvent()]
        : [subscriptionUpdatedEvent(), checkoutDataPackEvent(SUB_ID)];
    const toRun = repeat ? [...events, ...events] : events;
    for (const event of toRun) {
      const result = await handleStripeBillingEvent(event, {
        supabaseAdmin: admin,
        allocateRollingCredits: async () => undefined,
      });
      expect(result.status).toBe(200);
    }
    const { data: rows } = await admin
      .from('tenant_active_addons')
      .select('stripe_subscription_id, stripe_subscription_item_id')
      .eq('tenant_id', TENANT_ID)
      .eq('addon_catalog_id', DATA_PACK_ID)
      .eq('is_active', true);
    expect(rows?.length).toBe(1);
    expect(rows?.[0].stripe_subscription_id).toBe(SUB_ID);
    expect(rows?.[0].stripe_subscription_item_id).toBe(SI_ID);
  }

  test('checkout then subscription.updated leaves one row with item id', async () => {
    await runPair('checkout-first');
  });

  test('subscription.updated then checkout leaves one row with item id', async () => {
    await runPair('subscription-first');
  });

  test('duplicate delivery still leaves one row', async () => {
    await runPair('checkout-first', true);
  });

  test('activate_tenant_addon stacks two subscriptions', async () => {
    const first = await admin.rpc('activate_tenant_addon', {
      p_tenant_id: TENANT_ID,
      p_addon_catalog_id: DATA_PACK_ID,
      p_feature_id: 'data_chunks_addon',
      p_subscription_status: 'active',
      p_stripe_subscription_id: 'sub_styl435_a',
      p_stripe_subscription_item_id: 'si_styl435_a',
      p_price_paid_pence: 499,
    });
    const second = await admin.rpc('activate_tenant_addon', {
      p_tenant_id: TENANT_ID,
      p_addon_catalog_id: DATA_PACK_ID,
      p_feature_id: 'data_chunks_addon',
      p_subscription_status: 'active',
      p_stripe_subscription_id: 'sub_styl435_b',
      p_stripe_subscription_item_id: 'si_styl435_b',
      p_price_paid_pence: 499,
    });
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();
    expect(first.data?.outcome).toBe('inserted');
    expect(second.data?.outcome).toBe('inserted');

    const { data: rows } = await admin
      .from('tenant_active_addons')
      .select('id')
      .eq('tenant_id', TENANT_ID)
      .eq('addon_catalog_id', DATA_PACK_ID)
      .eq('is_active', true);
    expect(rows?.length).toBe(2);
  });
});