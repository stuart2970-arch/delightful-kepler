import { test, expect } from '@playwright/test';
import { createTestUser, TestUserSession } from './test-auth-helper';

const ACME = '10000000-0000-0000-0000-000000000001';
const GLOBEX = '10000000-0000-0000-0000-000000000002';

test.describe('Checkout GET session binding, price allow-list, and security headers', () => {
  let owner: TestUserSession;

  test.beforeAll(async () => {
    owner = await createTestUser({ tenantId: ACME, role: 'owner' });
  });

  test.afterAll(async () => {
    await owner?.cleanup();
  });

  test('signed-out GET redirects to login and does not open Stripe', async ({ request }) => {
    const res = await request.get(
      `/api/billing/checkout?plan=foundation&tenant_id=${GLOBEX}&customerEmail=person@example.com`,
      { maxRedirects: 0 },
    );
    expect(res.status()).toBe(303);
    const location = res.headers().location || '';
    expect(location).toContain('/login?next=');
    expect(location).not.toContain('stripe.com');
    const next = decodeURIComponent(new URL(location).searchParams.get('next') || '');
    expect(next.startsWith('/billing/checkout')).toBe(true);
    expect(next).toContain('plan=foundation');
    expect(next).not.toContain('tenant_id');
    expect(next).not.toContain('customerEmail');
    expect(next).not.toContain(GLOBEX);
  });

  test('signed-in GET uses the session tenant and ignores a foreign tenant id and email', async ({ request }) => {
    const res = await request.get(
      `/api/billing/checkout?plan=foundation&tenant_id=${GLOBEX}&customerEmail=other-person@example.com`,
      {
        maxRedirects: 0,
        headers: { Authorization: `Bearer ${owner.token}` },
      },
    );
    expect(res.status()).toBe(303);
    const location = res.headers().location || '';
    expect(location).toContain('/billing/checkout');
    expect(location).not.toContain('checkout.stripe.com');
    expect(res.headers()['x-checkout-tenant-id']).toBe(ACME);
    expect(res.headers()['x-checkout-customer-email']).toBe(owner.user.email);
    expect(res.headers()['x-checkout-customer-email']).not.toBe('other-person@example.com');
  });

  test('signed-in POST rejects an unknown add-on on foundation checkout', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: { Authorization: `Bearer ${owner.token}` },
      data: { plan: 'foundation', addons: ['not_a_real_addon'] },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain('sk_');
  });

  test('checkout GET rate limit returns 429', async ({ request }) => {
    const headers = {
      Authorization: `Bearer ${owner.token}`,
      'x-test-billing-rate-limit': '1',
      'x-test-billing-rate-key': `sec-${Date.now()}`,
    };
    const first = await request.get('/api/billing/checkout?plan=foundation', {
      maxRedirects: 0,
      headers,
    });
    expect(first.status()).toBe(303);
    const second = await request.get('/api/billing/checkout?plan=foundation', {
      maxRedirects: 0,
      headers,
    });
    expect(second.status()).toBe(429);
  });

  test('POST rejects a price id outside the catalogue and ignores a client email', async ({ request }) => {
    const rejected = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      data: { plan: 'foundation', priceId: 'price_not_in_catalogue', customerEmail: 'other-person@example.com' },
    });
    expect(rejected.status()).toBe(400);
    const rejectedBody = await rejected.json();
    expect(rejectedBody.error).toBe('Unknown price');

    const allowed = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      data: {
        plan: 'foundation',
        priceId: 'foundation',
        tenantId: GLOBEX,
        customerEmail: 'other-person@example.com',
      },
    });
    expect(allowed.status()).toBe(403);
  });

  test('POST plan checkout for the session tenant ignores a client email', async ({ request }) => {
    const res = await request.post('/api/billing/checkout', {
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      data: { plan: 'foundation', customerEmail: 'other-person@example.com' },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.metadata?.tenant_id).toBe(ACME);
    expect(body.customer_email).toBe(owner.user.email);
    expect(body.customer_email).not.toBe('other-person@example.com');
    expect(body.clientSecret).toContain('cs_test_mock');
    expect(body.embedded).toBe(true);
  });

  test('security headers are on the app and turnstile framing is unchanged', async ({ request }) => {
    const home = await request.get('/');
    const headers = home.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy']).toContain('microphone=(self)');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['x-powered-by']).toBeUndefined();
    expect(headers['x-frame-options']).toBeFalsy();
    expect(headers['content-security-policy']).toContain('frame-ancestors');
    expect(headers['strict-transport-security']).toBeFalsy();

    const turnstile = await request.get('/turnstile.html');
    const turnstileCsp = turnstile.headers()['content-security-policy'] || '';
    expect(turnstileCsp).toContain('frame-ancestors *');
    expect(turnstile.headers()['x-frame-options']).toBeFalsy();
    expect(turnstile.headers()['x-content-type-options']).toBeFalsy();
  });
});
