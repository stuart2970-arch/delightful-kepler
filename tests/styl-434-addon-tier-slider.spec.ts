import './direct-route-test-env';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createTestUser, type TestUserSession } from './test-auth-helper';
import {
  listSlidingTiers,
  tierAtStep,
} from '../src/lib/billing/sliding-addon-tiers';

const root = process.cwd();
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ISOLATED_TENANT = '43400000-0000-4000-8000-000000000434';

type SlidingCategory = 'landline' | 'mobile' | 'voice_pack' | 'sms_pack';

const CATEGORY_CONFIG: Record<
  SlidingCategory,
  {
    groupName: string;
    openModal: (page: import('@playwright/test').Page) => Promise<void>;
    catalogId: string;
    addonCatalogId: string;
    checkoutBody: (tier: ReturnType<typeof tierAtStep>) => Record<string, unknown>;
    readoutMatcher: RegExp;
    nextReadoutMatcher: RegExp;
  }
> = {
  landline: {
    groupName: 'landline-tier',
    catalogId: 'landline_addon',
    addonCatalogId: 'landline_addon',
    openModal: async (page) => {
      await page.goto('/dashboard?tab=telephony');
      await page.getByRole('button', { name: /Add Landline/i }).first().click();
      await expect(page.getByRole('heading', { name: 'Add a Landline Number' })).toBeVisible({
        timeout: 20000,
      });
    },
    checkoutBody: (tier) => ({
      addonCatalogId: 'landline_addon',
      customPricePence: tier.pricePence,
      customVoiceMinutes: tier.voiceMinutes,
    }),
    readoutMatcher: /£8\.99/,
    nextReadoutMatcher: /£9\.99/,
  },
  mobile: {
    groupName: 'mobile-tier',
    catalogId: 'mobile_addon',
    addonCatalogId: 'mobile_addon',
    openModal: async (page) => {
      await page.goto('/dashboard?tab=telephony');
      await page.getByRole('button', { name: /Add Mobile/i }).first().click();
      await expect(page.getByRole('heading', { name: 'Add a Mobile Number' })).toBeVisible({
        timeout: 20000,
      });
    },
    checkoutBody: (tier) => ({
      addonCatalogId: 'mobile_addon',
      customPricePence: tier.pricePence,
      customSms: tier.sms,
    }),
    readoutMatcher: /£10\.99/,
    nextReadoutMatcher: /£11\.99/,
  },
  voice_pack: {
    groupName: 'voice-pack-tier',
    catalogId: 'voice_pack_20',
    addonCatalogId: 'voice_pack_20',
    openModal: async (page) => {
      await page.goto('/dashboard?tab=billing');
      await expect(page.getByRole('heading', { name: 'One-off packs' })).toBeVisible({ timeout: 20000 });
      await page.getByRole('button', { name: /Purchase Voice Minutes/i }).click();
      await expect(page.getByTestId('voice-pack-tier-readout')).toBeVisible();
    },
    checkoutBody: (tier) => ({
      addonCatalogId: 'voice_pack_20',
      customPricePence: tier.pricePence,
      customVoiceMinutes: tier.voiceMinutes,
    }),
    readoutMatcher: /£14\.99/,
    nextReadoutMatcher: /£15\.99/,
  },
  sms_pack: {
    groupName: 'sms-pack-tier',
    catalogId: 'sms_pack_100',
    addonCatalogId: 'sms_pack_100',
    openModal: async (page) => {
      await page.goto('/dashboard?tab=billing');
      await expect(page.getByRole('heading', { name: 'One-off packs' })).toBeVisible({ timeout: 20000 });
      await page.getByRole('button', { name: /Purchase SMS Credits/i }).click();
      await expect(page.getByTestId('sms-pack-tier-readout')).toBeVisible();
    },
    checkoutBody: (tier) => ({
      addonCatalogId: 'sms_pack_100',
      customPricePence: tier.pricePence,
      customSms: tier.sms,
    }),
    readoutMatcher: /£5\.99/,
    nextReadoutMatcher: /£6\.99/,
  },
};

test.describe('AddOnUpsellModal catalogue tier sliders', () => {
  test.skip(!serviceKey, 'Requires the local Supabase service role key');

  let admin: SupabaseClient;
  let session: TestUserSession;

  test.beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { error: tenantError } = await admin.from('tenants').upsert({
      id: ISOLATED_TENANT,
      tenant_id: ISOLATED_TENANT,
      company_name: 'Addon Tier Slider Test',
      slug: 'addon-tier-slider-434',
      plan_tier: 'foundation',
      is_active: true,
      subscription_status: 'active',
    });
    expect(tenantError).toBeNull();

    session = await createTestUser({ tenantId: ISOLATED_TENANT, role: 'owner' });
  });

  test.afterAll(async () => {
    if (admin) {
      await admin.from('profiles').delete().eq('tenant_id', ISOLATED_TENANT);
      await admin.from('tenants').delete().eq('id', ISOLATED_TENANT);
    }
    if (session) await session.cleanup();
  });

  async function signIn(page: import('@playwright/test').Page) {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill(session.user.email);
    await page.locator('input[type="password"]').fill('Password123!');
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
  }

  test('SlidingAddonTierPicker uses range slider with step indices (not radio cards)', () => {
    const modal = readFileSync(join(root, 'src/components/AddOnUpsellModal.tsx'), 'utf8');
    const picker = readFileSync(join(root, 'src/components/SlidingAddonTierPicker.tsx'), 'utf8');
    expect(modal).toContain('SlidingAddonTierPicker');
    expect(picker).toContain('type="range"');
    expect(picker).not.toContain('type="radio"');
    expect(picker).toContain('aria-valuetext');
  });

  test('modal titles use Pack wording for one-off voice and SMS', () => {
    const modal = readFileSync(join(root, 'src/components/AddOnUpsellModal.tsx'), 'utf8');
    expect(modal).toContain("case 'voice_pack': return voiceItem?.name || 'Voice Minutes Pack'");
    expect(modal).toContain("case 'sms_pack': return smsItem?.name || 'SMS Pack'");
    expect(modal).not.toContain('Voice Minutes Bolt-on');
    expect(modal).not.toContain('SMS Messages Bolt-on');
  });

  for (const category of ['landline', 'mobile', 'voice_pack', 'sms_pack'] as const) {
    test(`${category}: keyboard step updates readout and checkout sends catalogue price`, async ({
      page,
      request,
    }) => {
      const config = CATEGORY_CONFIG[category];
      const addonsRes = await request.get(`/api/billing/addons?category=${category}`);
      expect(addonsRes.status()).toBe(200);
      const addonsBody = await addonsRes.json();
      const list = Array.isArray(addonsBody) ? addonsBody : addonsBody.addons || [];
      const catalogItem = list.find((item: { id?: string }) => item.id === config.catalogId);
      expect(catalogItem).toBeTruthy();
      const tier0 = tierAtStep(catalogItem, 0);
      const tier1 = tierAtStep(catalogItem, 1);

      await signIn(page);
      await config.openModal(page);

      const readout = page.getByTestId(`${config.groupName}-readout`);
      const slider = page.getByTestId(`${config.groupName}-slider`);

      await expect(readout).toContainText(config.readoutMatcher);
      await expect(slider).toHaveAttribute('aria-valuenow', '0');

      let checkoutPayload: Record<string, unknown> | null = null;
      await page.route('**/api/billing/checkout', async (route) => {
        checkoutPayload = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            clientSecret: 'cs_test_slider_secret_mock',
            sessionId: 'cs_test_slider',
            embedded: true,
            returnUrl: 'http://localhost:3001/billing/return?session_id={CHECKOUT_SESSION_ID}',
          }),
        });
      });

      await slider.focus();
      await page.keyboard.press('ArrowRight');
      await expect(readout).toContainText(config.nextReadoutMatcher);
      await expect(slider).toHaveAttribute('aria-valuenow', '1');

      const tiers = listSlidingTiers(catalogItem);
      expect(tiers[1].pricePence).toBe(tier1.pricePence);

      const subscribeLabel =
        category === 'landline'
          ? /Subscribe at/i
          : category === 'mobile'
            ? /Subscribe at/i
            : category === 'voice_pack'
              ? /Purchase .* Voice Minutes/i
              : /Purchase .* messages/i;

      await page.getByRole('button', { name: subscribeLabel }).click();

      await expect.poll(() => checkoutPayload).not.toBeNull();
      expect(checkoutPayload).toMatchObject(config.checkoutBody(tier1));

      const invalidProbe = await request.post('/api/billing/checkout', {
        headers: {
          Authorization: `Bearer ${session.token}`,
          'Content-Type': 'application/json',
        },
        data: {
          ...config.checkoutBody(tier0),
          customPricePence: tier0.pricePence + 50,
        },
      });
      expect(invalidProbe.status()).toBe(400);
    });
  }
});