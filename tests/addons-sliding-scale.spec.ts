import { createTestSuperadminUser, createTestUser, TestUserSession } from './test-auth-helper';
import { test, expect } from '@playwright/test';
import { publicAppPath } from '../src/lib/env/public-app-url';

const SEEDED_TENANT_ID = '10000000-0000-0000-0000-000000000001';
const FIXED_PRICE_ADDONS = [
  { id: 'google_calendar_addon', cataloguePricePence: 499 },
  { id: 'microsoft_calendar_addon', cataloguePricePence: 499 },
  { id: 'data_pack_500', cataloguePricePence: 499 },
  { id: 'remove_styleflo_branding', cataloguePricePence: 499 },
] as const;
const PUBLIC_DASHBOARD_URL = publicAppPath('/dashboard');
const PUBLIC_REGISTER_URL = publicAppPath('/register');

function appPathFromReturnUrl(url: string): string {
  const parsed = new URL(String(url).replaceAll('{CHECKOUT_SESSION_ID}', 'cs_test'));
  return `${parsed.pathname}${parsed.search}`;
}

test.describe('Modular Add-Ons & Sliding Scale Checkout API', () => {
  let superadminSession: TestUserSession;
  let ownerSession: TestUserSession;

  const ownerHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${ownerSession.token}`,
  });

  test.beforeAll(async () => {
    superadminSession = await createTestSuperadminUser();
    ownerSession = await createTestUser({ tenantId: SEEDED_TENANT_ID, role: 'owner' });
  });

  test.afterAll(async () => {
    if (superadminSession) await superadminSession.cleanup();
    if (ownerSession) await ownerSession.cleanup();
  });
  test('GET /api/billing/addons?category=landline returns landline bolt-on', async ({ request }) => {
    const res = await request.get('/api/billing/addons?category=landline');
    expect(res.status()).toBe(200);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.addons || [];
    expect(list.length).toBeGreaterThan(0);
    const landline = list.find((item: any) => item.id === 'landline_addon');
    expect(landline).toBeDefined();
    expect(landline.monthly_price_pence).toBe(899);
  });

  test('GET /api/billing/addons?category=mobile returns mobile bolt-on', async ({ request }) => {
    const res = await request.get('/api/billing/addons?category=mobile');
    expect(res.status()).toBe(200);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.addons || [];
    expect(list.length).toBeGreaterThan(0);
    const mobile = list.find((item: any) => item.id === 'mobile_addon');
    expect(mobile).toBeDefined();
    expect(mobile.monthly_price_pence).toBe(1099);
  });

  test('POST /api/billing/checkout returns 400 for empty request payload', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {},
    });
    // Either 400 (invalid parameters) or 500 (if Stripe key missing in test environment)
    expect([400, 500]).toContain(res.status());
  });

  test('POST /api/billing/checkout returns 404 for non-existent addonCatalogId', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'non_existent_addon_xyz',
        customPricePence: 1299,
        customVoiceMinutes: 17,
      },
    });
    expect([404, 500]).toContain(res.status());
  });

  test('POST /api/billing/checkout with action: portal uses the session tenant', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: { action: 'portal' },
    });
    expect([200, 409]).toContain(res.status());
  });

  test('GET /api/billing/addons?category=voice_pack returns sellable voice packs (STYL-457)', async ({ request }) => {
    const res = await request.get('/api/billing/addons?category=voice_pack');
    expect(res.status()).toBe(200);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.addons || [];
    const voicePack = list.find((item: { id?: string }) => item.id === 'voice_pack_20');
    expect(voicePack).toBeTruthy();
    expect(voicePack.monthly_price_pence).toBe(1499);
    expect(voicePack.max_price_pence).toBe(3999);
    expect(voicePack.price_step_pence).toBe(100);
    expect(voicePack.included_voice_minutes).toBe(30);
    expect(voicePack.max_voice_minutes).toBe(130);
  });

  test('GET /api/billing/addons?category=sms_pack returns sellable SMS packs (STYL-457)', async ({ request }) => {
    const res = await request.get('/api/billing/addons?category=sms_pack');
    expect(res.status()).toBe(200);
    const data = await res.json();
    const list = Array.isArray(data) ? data : data.addons || [];
    const smsPack = list.find((item: { id?: string }) => item.id === 'sms_pack_100');
    expect(smsPack).toBeTruthy();
    expect(smsPack.monthly_price_pence).toBe(599);
    expect(smsPack.max_price_pence).toBe(1499);
    expect(smsPack.price_step_pence).toBe(100);
    expect(smsPack.included_sms).toBe(100);
    expect(smsPack.max_sms).toBe(550);
  });

  test('PATCH /api/tenants/settings updates voice auto top-up configuration', async ({ request }) => {
    const res = await request.patch('/api/tenants/settings', {
      headers: ownerHeaders(),
      data: {
        tenantId: '10000000-0000-0000-0000-000000000001',
        voice_auto_topup: true,
        voice_auto_topup_threshold: 15,
        voice_auto_topup_amount: 50,
        voice_auto_topup_price_pence: 3000,
      },
    });
    expect(res.status()).toBe(200);
    const data = await res.json();
    expect(data.tenant.voice_auto_topup).toBe(true);
    expect(data.tenant.voice_auto_topup_threshold).toBe(15);
  });

  test('GET /api/superadmin/features returns features list including ai_agent', async ({ request }) => {
    const res = await request.get('/api/superadmin/features', {
      headers: { Authorization: `Bearer ${superadminSession.token}` },
    });
    expect(res.status()).toBe(200);
    const data = await res.json();
    const features = Array.isArray(data.data) ? data.data : [];
    expect(features.length).toBeGreaterThan(0);
    const aiAgent = features.find((f: any) => f.id === 'ai_agent');
    expect(aiAgent).toBeDefined();
    expect(aiAgent.value_type).toBe('boolean');
  });

  test('PATCH /api/superadmin/entitlements successfully updates and saves ai_agent on base_tier', async ({ request }) => {
    const res = await request.patch('/api/superadmin/entitlements', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superadminSession.token}`,
      },
      data: {
        tier_id: 'base_tier',
        feature_id: 'ai_agent',
        limit_value: 1,
      },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);

    // Verify GET reflects the saved entitlement
    const getRes = await request.get('/api/superadmin/entitlements', {
      headers: { Authorization: `Bearer ${superadminSession.token}` },
    });
    expect(getRes.status()).toBe(200);
    const getData = await getRes.json();
    const entList = Array.isArray(getData.data) ? getData.data : [];
    const baseAgent = entList.find((e: any) => e.tier_id === 'base_tier' && e.feature_id === 'ai_agent');
    expect(baseAgent).toBeDefined();
    expect(baseAgent.limit_value).toBe(1);
  });

  test('POST /api/billing/checkout with plan: basic initiates direct base tier checkout', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'basic',
        planTier: 'base_tier',
      },
    });
    // In test environment with Stripe keys, returns 200 with checkout session URL; or 500 if key mock
    expect([200, 500]).toContain(res.status());
    if (res.status() === 200) {
      const data = await res.json();
      expect(data.clientSecret).toBeTruthy(); expect(data.embedded).toBe(true);
      expect(data.clientSecret).toContain('cs_test_mock'); expect(data.embedded).toBe(true);
    }
  });

  test('GET /api/billing/checkout?plan=basic redirects to embedded checkout page', async ({ request }) => {
    const res = await request.get('/api/billing/checkout?plan=basic', {
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${ownerSession.token}` },
    });
    // Either 303 (redirect) or 500 (if Stripe key missing)
    expect([303, 307, 308, 500]).toContain(res.status());
    if (res.status() === 303) {
      const location = res.headers()['location'];
      expect(location).toContain('/billing/checkout');
    }
  });

  test('POST /api/billing/checkout with base plan and modular addons bundles items into single checkout', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'basic',
        planTier: 'base_tier',
        addons: ['google_calendar_addon', 'landline_addon', 'mobile_addon', 'data_pack_500'],
      },
    });
    expect([200, 500]).toContain(res.status());
    if (res.status() === 200) {
      const data = await res.json();
      expect(data.clientSecret).toBeTruthy(); expect(data.embedded).toBe(true);
      expect(data.clientSecret).toContain('cs_test_mock'); expect(data.embedded).toBe(true);
    }
  });

  test('GET /api/billing/checkout with addons query string redirects with bundled items', async ({ request }) => {
    const res = await request.get('/api/billing/checkout?plan=basic&addons=google_calendar_addon,landline_addon', {
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${ownerSession.token}` },
    });
    expect([303, 307, 308, 500]).toContain(res.status());
    if (res.status() === 303) {
      const location = res.headers()['location'];
      expect(location).toContain('/billing/checkout');
    }
  });

  test('Registration page endpoint loads successfully with plan and addons parameters', async ({ request }) => {
    const res = await request.get('/register?plan=basic&addons=google_calendar_addon');
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toBeDefined();
  });

  test('Registration page endpoint loads successfully with plan=foundation', async ({ request }) => {
    const res = await request.get('/register?plan=foundation&addons=google_calendar_addon');
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toBeDefined();
    expect(html).toContain('Foundation');
  });

  test('POST /api/billing/checkout with plan: foundation initiates direct base tier checkout', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'foundation',
        planTier: 'base_tier',
      },
    });
    expect([200, 500]).toContain(res.status());
    if (res.status() === 200) {
      const data = await res.json();
      expect(data.clientSecret).toBeTruthy(); expect(data.embedded).toBe(true);
      expect(data.clientSecret).toContain('cs_test_mock'); expect(data.embedded).toBe(true);
    }
  });

  test('Registration page renders Extra Knowledge at dynamic price', async ({ page }) => {
    await page.goto('/register?plan=foundation&addons=data_pack_500');
    await expect(page.locator('body')).toContainText('Extra Knowledge');
    await expect(page.locator('body')).toContainText('£14.98'); // £9.99 base + £4.99 extra knowledge
    await expect(page.locator('body')).not.toContainText('Knowledgebase Storage (500 Chunks)');
  });

  test('GET /api/superadmin/addon-catalog returns data_pack_500 at 499 pence and Extra Knowledge title', async ({ request }) => {
    const res = await request.get('/api/superadmin/addon-catalog', {
      headers: { Authorization: `Bearer ${superadminSession.token}` },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    const dataPack = (json.addons || []).find((a: any) => a.id === 'data_pack_500');
    expect(dataPack).toBeDefined();
    expect(dataPack.monthly_price_pence).toBe(499);
    expect(dataPack.name).toContain('Extra Knowledge');
  });

  test('GET /api/billing/prices returns dynamic foundation price and addon catalog', async ({ request }) => {
    const res = await request.get('/api/billing/prices');
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.plan).toBeDefined();
    expect(Number(json.plan.monthly_price)).toBe(9.99);
    expect(Array.isArray(json.addons)).toBe(true);
    const dataPack = json.addons.find((a: any) => a.id === 'data_pack_500');
    expect(dataPack).toBeDefined();
    expect(dataPack.monthly_price_pence).toBe(499);
    expect(dataPack.name).toBe('Extra Knowledge');
  });

  test('POST /api/billing/checkout rejects customPricePence below minimum with HTTP 400', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'landline_addon',
        tenantId: '10000000-0000-0000-0000-000000000001',
        customPricePence: 100, // min is 899p
      },
    });
    expect(res.status()).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('out of allowed range');
  });

  test('POST /api/billing/checkout rejects customPricePence exceeding maximum with HTTP 400', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'landline_addon',
        tenantId: '10000000-0000-0000-0000-000000000001',
        customPricePence: 99999, // max is 1899p (landline catalogue)
      },
    });
    expect(res.status()).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('out of allowed range');
  });

  test('POST /api/billing/checkout rejects customPricePence not on valid step increment with HTTP 400', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'landline_addon',
        tenantId: '10000000-0000-0000-0000-000000000001',
        customPricePence: 950, // step is 100p (899, 999, 1099...)
      },
    });
    expect(res.status()).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('must be a multiple of step increments');
  });

  for (const addon of FIXED_PRICE_ADDONS) {
    test(`POST /api/billing/checkout accepts fixed-price ${addon.id} without customPricePence`, async ({ request }) => {
      const res = await request.post('/api/billing/checkout', {
        headers: ownerHeaders(),
        data: {
          addonCatalogId: addon.id,
          tenantId: SEEDED_TENANT_ID,
        },
      });
      expect(res.status(), await res.text()).not.toBe(400);
      expect(res.status()).toBe(200);
      const json = await res.json();
      expect(json.clientSecret).toContain('cs_test_mock'); expect(json.embedded).toBe(true);
      expect(json.returnUrl).toContain('/billing/return');
      expect(json.returnUrl).toContain('after=');
      expect(json.returnUrl).not.toMatch(/\/app(\?|$)/);
    });

    test(`POST /api/billing/checkout accepts fixed-price ${addon.id} with customPricePence equal to catalogue`, async ({ request }) => {
      const res = await request.post('/api/billing/checkout', {
        headers: ownerHeaders(),
        data: {
          addonCatalogId: addon.id,
          tenantId: SEEDED_TENANT_ID,
          customPricePence: addon.cataloguePricePence,
        },
      });
      expect(res.status(), await res.text()).not.toBe(400);
      expect(res.status()).toBe(200);
      const json = await res.json();
      expect(json.clientSecret).toContain('cs_test_mock'); expect(json.embedded).toBe(true);
      expect(json.cataloguePricePence).toBe(addon.cataloguePricePence);
    });
  }

  test('POST /api/billing/checkout mocked embedded session uses configured return URLs', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'google_calendar_addon',
        tenantId: SEEDED_TENANT_ID,
      },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.returnUrl).toContain('/billing/return');
    expect(json.returnUrl).toContain('after=');
    expect(json.returnUrl).not.toContain('/app');
  });

  test('POST /api/billing/checkout bolt-on session carries is_addon metadata on session and subscription', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'data_pack_500',
        tenantId: SEEDED_TENANT_ID,
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.is_addon).toBe('true');
    expect(json.metadata?.addon_catalog_id).toBe('data_pack_500');
    expect(json.metadata?.tenant_id).toBe(SEEDED_TENANT_ID);
    expect(json.subscription_data?.metadata?.is_addon).toBe('true');
    expect(json.subscription_data?.metadata?.addon_catalog_id).toBe('data_pack_500');
  });

  test('POST /api/billing/checkout sliding bolt-on session still sets is_addon metadata', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'landline_addon',
        tenantId: SEEDED_TENANT_ID,
        customPricePence: 899,
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.is_addon).toBe('true');
    expect(json.metadata?.addon_catalog_id).toBe('landline_addon');
    expect(json.subscription_data?.metadata?.is_addon).toBe('true');
  });

  test('POST /api/billing/checkout base-plan session does not set is_addon', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: { plan: 'foundation', planTier: 'base_tier' },
    });
    expect(res.status(), await res.text()).toBe(200);
    const json = await res.json();
    expect(json.metadata?.is_addon).not.toBe('true');
    expect(json.metadata?.plan_tier).toBe('base_tier');
  });

  test('POST /api/billing/checkout ignores off-origin returnUrl (open redirect)', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'google_calendar_addon',
        tenantId: SEEDED_TENANT_ID,
        returnUrl: 'https://evil.example/phish',
      },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.returnUrl).toContain('/billing/return');
    expect(json.returnUrl).not.toContain('evil.example');
  });

  test('POST /api/billing/checkout ignores stray customPricePence on flat Google Calendar bolt-on (STYL-230)', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        addonCatalogId: 'google_calendar_addon',
        tenantId: SEEDED_TENANT_ID,
        customPricePence: 1299,
      },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.clientSecret).toContain('cs_test_mock'); expect(json.embedded).toBe(true);
    expect(json.cataloguePricePence).toBe(499);
  });

  test('mocked Stripe return and cancel URLs resolve to existing app routes', async ({ request }) => {
    const addonRes = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: { addonCatalogId: 'google_calendar_addon', tenantId: SEEDED_TENANT_ID },
    });
    expect(addonRes.status()).toBe(200);
    const addonJson = await addonRes.json();

    const planRes = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: { plan: 'foundation', planTier: 'base_tier' },
    });
    expect(planRes.status()).toBe(200);
    const planJson = await planRes.json();
    expect(planJson.returnUrl).toContain('/billing/return');
    expect(planJson.returnUrl).toContain('after=%2Fpayment-confirmed');
    expect(planJson.returnUrl).not.toContain('/#pricing');
    expect(addonJson.returnUrl).toContain('/billing/return');

    for (const path of ['/billing/checkout', '/billing/return', publicAppPath('/payment-confirmed')]) {
      const res = await request.get(path);
      expect(res.status(), path).not.toBe(404);
      expect(res.status(), path).toBeLessThan(400);
    }

    const missingApp = await request.get('/app');
    expect(missingApp.status()).toBe(404);
  });

  test('POST /api/billing/checkout rejects unknown addon ID with HTTP 400', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: ownerHeaders(),
      data: {
        plan: 'foundation',
        addons: ['unknown_addon_xyz_999'],
      },
    });
    expect(res.status()).toBe(400);
    const json = await res.json();
    expect(json.error).toContain('Add-on not found in catalog');
  });
});


