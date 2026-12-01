import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestUser, type TestUserSession } from './test-auth-helper';

const root = process.cwd();

test.describe('STYL-434 AddOnUpsellModal tier cards', () => {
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

  test('modal uses accessible tier radiogroup instead of range sliders', () => {
    const modal = readFileSync(join(root, 'src/components/AddOnUpsellModal.tsx'), 'utf8');
    const picker = readFileSync(join(root, 'src/components/SlidingAddonTierPicker.tsx'), 'utf8');
    expect(modal).toContain('SlidingAddonTierPicker');
    expect(modal).not.toContain('type="range"');
    expect(picker).toContain('role="radiogroup"');
    expect(picker).toContain('type="radio"');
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