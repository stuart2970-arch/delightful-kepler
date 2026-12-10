import { test, expect } from '@playwright/test';
import { createTestUser, type TestUserSession } from './test-auth-helper';

test.describe('STYL-434 AddOnUpsellModal tier checkout validation', () => {
  let ownerSession: TestUserSession;

  test.beforeAll(async () => {
    ownerSession = await createTestUser({
      tenantId: '10000000-0000-0000-0000-000000000001',
      role: 'owner',
    });
  });

  test.afterAll(async () => {
    if (ownerSession) await ownerSession.cleanup();
  });

  test('checkout rejects an invalid custom price for landline', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerSession.token}`,
      },
      data: {
        addonCatalogId: 'landline_addon',
        customPricePence: 950,
        customVoiceMinutes: 20,
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(String(body.error || '')).toMatch(/tier|range|step/i);
  });
});