import { test, expect } from '@playwright/test';
import { createTestNormalUser, type TestUserSession } from './test-auth-helper';

test.describe('Meta Pixel & CookieYes Consent Tracking', () => {
  let owner: TestUserSession;

  test.beforeAll(async () => {
    owner = await createTestNormalUser();
  });

  test.afterAll(async () => {
    if (owner) await owner.cleanup();
  });

  test('session-details API returns payment details without exposing personal data', async ({ request }) => {
    const res = await request.get('/api/billing/session-details?session_id=cs_test_mock_123', {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(res.status()).toBe(200);

    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.amount_paid).toBe(9.99);
    expect(json.currency).toBe('GBP');
    expect(json.order_id).toContain('test_order_cs_test_mock_123');

  // Security & Privacy Verification: No personal data
    expect(json.customer_name).toBeUndefined();
    expect(json.email).toBeUndefined();
    expect(json.customer_email).toBeUndefined();
    expect(json.address).toBeUndefined();
  });

  test('payment-confirmed page does not fire Purchase event when CookieYes advertising consent is missing', async ({ page }) => {
    // Collect all fbq calls in window
    await page.addInitScript(() => {
      (window as any).__fbqCalls = [];
      (window as any).fbq = (...args: any[]) => {
        (window as any).__fbqCalls.push(args);
      };
    });

    await page.goto('/payment-confirmed?session_id=cs_test_mock_123');
    await page.waitForSelector('text=Payment confirmed');

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls);
    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase');
    expect(purchaseCalls.length).toBe(0);
  });

  test('payment-confirmed page fires Purchase event once when CookieYes advertising consent is granted', async ({ page }) => {
    const { encodeSupabaseSessionCookies, resolveSupabaseAuthStorageKey } = await import(
      './helpers/supabase-session-cookies'
    );
    const { createClient } = await import('@supabase/supabase-js');
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
    const anon = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    const { data: login } = await anon.auth.signInWithPassword({
      email: owner.user.email,
      password: 'Password123!',
    });
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, login.session!);
    await page.context().addCookies(
      cookieHeader.split('; ').map((pair) => {
        const eq = pair.indexOf('=');
        return {
          name: pair.slice(0, eq),
          value: pair.slice(eq + 1),
          domain: 'localhost',
          path: '/',
        };
      }),
    );

    await page.addInitScript(() => {
      document.cookie = 'cookieyes-consent=action:yes,advertisement:yes; path=/';
      (window as any).getCkyConsent = () => ({
        categories: { advertisement: true },
      });
      (window as any).__fbqCalls = [];
      (window as any).fbq = (...args: any[]) => {
        (window as any).__fbqCalls.push(args);
      };
    });

    await page.goto('/payment-confirmed?session_id=cs_test_mock_456');
    await page.waitForSelector('text=Payment confirmed');

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls);
    const initCalls = fbqCalls.filter((c: any[]) => c[0] === 'init');
    expect(initCalls.length).toBeGreaterThanOrEqual(1);
    expect(initCalls[0][1]).toBe('1072502378701795');

    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase');
    expect(purchaseCalls.length).toBe(1);
    expect(purchaseCalls[0][2].currency).toBe('GBP');
    expect(purchaseCalls[0][3].eventID).toBe('test_order_cs_test_mock_456');
  });

  test('when inside an iframe, CookieYes banner is NOT loaded and Purchase postMessage uses an explicit origin', async ({ page }) => {
    const { encodeSupabaseSessionCookies, resolveSupabaseAuthStorageKey } = await import(
      './helpers/supabase-session-cookies'
    );
    const { createClient } = await import('@supabase/supabase-js');
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
    const anon = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    const { data: login } = await anon.auth.signInWithPassword({
      email: owner.user.email,
      password: 'Password123!',
    });
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, login.session!);
    await page.context().addCookies(
      cookieHeader.split('; ').map((pair) => {
        const eq = pair.indexOf('=');
        return {
          name: pair.slice(0, eq),
          value: pair.slice(eq + 1),
          domain: 'localhost',
          path: '/',
        };
      }),
    );

    await page.addInitScript(() => {
      const original = window.postMessage.bind(window);
      window.postMessage = function postMessageCapture(
        data: unknown,
        targetOrigin: string,
        ...rest: unknown[]
      ) {
        (window as any).__capturedPostMessage = (window as any).__capturedPostMessage || [];
        (window as any).__capturedPostMessage.push({ data, targetOrigin });
        return original(data, targetOrigin, ...rest);
      };
    });

    await page.goto('/');

    await page.evaluate(() => {
      const iframe = document.createElement('iframe');
      iframe.id = 'test-iframe';
      iframe.src = '/payment-confirmed?session_id=cs_test_mock_iframe';
      iframe.style.width = '800px';
      iframe.style.height = '600px';
      document.body.appendChild(iframe);
    });

    const iframeElement = page.frameLocator('#test-iframe');
    await expect(iframeElement.locator('text=Payment confirmed')).toBeVisible({ timeout: 15000 });

    const iframeCookieyes = await iframeElement.locator('#cookieyes').count();
    expect(iframeCookieyes).toBe(0);

    const captured = await page.evaluate(() => (window as any).__capturedPostMessage || []);
    const purchaseMessage = captured.find(
      (entry: { data: unknown }) =>
        entry.data &&
        typeof entry.data === 'object' &&
        (entry.data as { type?: string }).type === 'STYLEFLO_PURCHASE',
    );
    expect(purchaseMessage).toBeDefined();
    expect((purchaseMessage.data as { event: string }).event).toBe('Purchase');
    expect((purchaseMessage.data as { currency: string }).currency).toBe('GBP');
    expect((purchaseMessage.data as { eventID: string }).eventID).toBe('test_order_cs_test_mock_iframe');
    expect(purchaseMessage.targetOrigin).not.toBe('*');
  });
});