import { test, expect } from '@playwright/test';
import { createTestUser, type TestUserSession } from './test-auth-helper';
import {
  listSlidingTiers,
  resolveSlidingCheckoutFromCatalog,
  tierAtStep,
} from '../src/lib/billing/sliding-addon-tiers';
import {
  resolveSignupAddonTierForCheckout,
  signupAddonPriceQueryKey,
} from '../src/lib/billing/signup-addon-tier-params';

const SEEDED_TENANT_ID = '10000000-0000-0000-0000-000000000001';

test.describe('STYL-458 signup addon tier query params', () => {
  let ownerSession: TestUserSession;

  test.beforeAll(async () => {
    ownerSession = await createTestUser({ tenantId: SEEDED_TENANT_ID, role: 'owner' });
  });

  test.afterAll(async () => {
    if (ownerSession) await ownerSession.cleanup();
  });

  const ownerHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${ownerSession.token}`,
  });

  async function loadSlidingCatalog(
    request: import('@playwright/test').APIRequestContext,
    catalogId: string,
    category: string,
  ) {
    const res = await request.get(`/api/billing/addons?category=${category}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    const list = Array.isArray(body) ? body : body.addons || [];
    return list.find((item: { id?: string }) => item.id === catalogId);
  }

  test('catalogue ids: mobile_addon and landline_addon with expected entry tiers', async ({ request }) => {
    const mobile = await loadSlidingCatalog(request, 'mobile_addon', 'mobile');
    const landline = await loadSlidingCatalog(request, 'landline_addon', 'landline');
    expect(mobile?.id).toBe('mobile_addon');
    expect(landline?.id).toBe('landline_addon');
    expect(mobile?.monthly_price_pence).toBe(1099);
    expect(landline?.monthly_price_pence).toBe(899);
    expect(mobile?.included_sms).toBe(100);
    expect(mobile?.max_sms).toBe(500);
    expect(landline?.max_price_pence).toBe(1899);
  });

  test('valid mobile tier price is charged in foundation signup checkout session', async ({ request }) => {
    const mobile = await loadSlidingCatalog(request, 'mobile_addon', 'mobile');
    const tiers = listSlidingTiers(mobile);
    const mid = tiers[Math.min(2, tiers.length - 1)];

    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'foundation',
        addons: ['mobile_addon'],
        addonPrices: { mobile_addon: mid.pricePence },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.[signupAddonPriceQueryKey('mobile_addon')]).toBe(String(mid.pricePence));
    const amounts = json.checkout_line_item_amounts_pence as Array<number | string | null>;
    expect(amounts).toContain(mid.pricePence);
    expect(amounts).not.toContain(mobile.monthly_price_pence);
  });

  test('valid landline tier price is charged in foundation signup checkout session', async ({ request }) => {
    const landline = await loadSlidingCatalog(request, 'landline_addon', 'landline');
    const tier = tierAtStep(landline, 3);

    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'foundation',
        addons: ['landline_addon'],
        addonPrices: { landline_addon: tier.pricePence },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.[signupAddonPriceQueryKey('landline_addon')]).toBe(String(tier.pricePence));
    const amounts = json.checkout_line_item_amounts_pence as Array<number | string | null>;
    expect(amounts).toContain(tier.pricePence);
  });

  test('tampered off-tier mobile price falls back to entry tier in checkout', async ({ request }) => {
    const mobile = await loadSlidingCatalog(request, 'mobile_addon', 'mobile');
    const entry = tierAtStep(mobile, 0);
    const bad = entry.pricePence + 50;

    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'foundation',
        addons: ['mobile_addon'],
        addonPrices: { mobile_addon: bad },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.[signupAddonPriceQueryKey('mobile_addon')]).toBe(String(entry.pricePence));
    const amounts = json.checkout_line_item_amounts_pence as Array<number | string | null>;
    expect(amounts).toContain(entry.pricePence);
    expect(amounts).not.toContain(bad);
  });

  test('missing tier param uses entry tier for mobile signup checkout', async ({ request }) => {
    const mobile = await loadSlidingCatalog(request, 'mobile_addon', 'mobile');
    const entry = tierAtStep(mobile, 0);

    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'foundation',
        addons: ['mobile_addon'],
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.[signupAddonPriceQueryKey('mobile_addon')]).toBe(String(entry.pricePence));
    const amounts = json.checkout_line_item_amounts_pence as Array<number | string | null>;
    expect(amounts).toContain(entry.pricePence);
  });

  test('resolveSignupAddonTierForCheckout matches catalogue validation', () => {
    const mobile = {
      monthly_price_pence: 1099,
      max_price_pence: 1499,
      price_step_pence: 100,
      included_sms: 100,
      max_sms: 500,
    };
    const valid = resolveSlidingCheckoutFromCatalog(mobile, 1199);
    expect(valid.ok).toBe(true);
    const fromSignup = resolveSignupAddonTierForCheckout(mobile, 1199);
    if (valid.ok) {
      expect(fromSignup.pricePence).toBe(valid.pricePence);
      expect(fromSignup.matchedRequestedPrice).toBe(true);
    }
    const fallback = resolveSignupAddonTierForCheckout(mobile, 1150);
    expect(fallback.pricePence).toBe(1099);
    expect(fallback.matchedRequestedPrice).toBe(false);
  });

  test('register page summary reflects valid mobile tier query param', async ({ page, request }) => {
    const mobile = await loadSlidingCatalog(request, 'mobile_addon', 'mobile');
    const tier = tierAtStep(mobile, 2);
    const priceKey = signupAddonPriceQueryKey('mobile_addon');
    await page.goto(`/register?plan=foundation&addons=mobile_addon&${priceKey}=${tier.pricePence}`);
    const pounds = (tier.pricePence / 100).toFixed(2);
    await expect(page.locator('body')).toContainText('Foundation Plan', { timeout: 20000 });
    await expect(page.locator('body')).toContainText(`£${pounds}`);
    await expect(page.locator('body')).toContainText('texts');
  });
});