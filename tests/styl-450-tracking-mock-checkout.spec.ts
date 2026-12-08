import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { createTestNormalUser, type TestUserSession } from './test-auth-helper';
import {
  encodeSupabaseSessionCookies,
  resolveSupabaseAuthStorageKey,
} from '@/lib/billing/playwright-session-cookies';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';

async function signInSessionForUser(user: TestUserSession) {
  const anon = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  const { data, error } = await anon.auth.signInWithPassword({
    email: user.user.email,
    password: 'Password123!',
  });
  if (error || !data.session) {
    throw new Error(`signInSessionForUser failed: ${error?.message}`);
  }
  return data.session;
}

test.describe('STYL-450 tracking and mock checkout', () => {
  let owner: TestUserSession;

  test.beforeAll(async () => {
    owner = await createTestNormalUser();
  });

  test.afterAll(async () => {
    if (owner) await owner.cleanup();
  });

  test('session-details mock requires authentication', async ({ request }) => {
    const signedOut = await request.get('/api/billing/session-details?session_id=cs_test_mock_123');
    expect(signedOut.status()).toBe(401);
  });

  test('authenticated session-details mock returns paid fixture in non-production', async ({ request }) => {
    const res = await request.get('/api/billing/session-details?session_id=cs_test_mock_123', {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(res.status()).toBe(200);
    const json = await res.json();
    expect(json.amount_paid).toBe(9.99);
  });

  test('trial checkout shows StartTrial with predicted_ltv and no Purchase', async ({ page }) => {
    const session = await signInSessionForUser(owner);
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, session);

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
      (window as any).getCkyConsent = () => ({ categories: { advertisement: true } });
      (window as any).__fbqCalls = [];
      (window as any).fbq = (...args: any[]) => {
        (window as any).__fbqCalls.push(args);
      };
      (window as any).dataLayer = [];
    });

    await page.goto('/payment-confirmed?session_id=cs_test_mock_trial');
    await page.getByText('Free trial started').waitFor();

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls);
    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase');
    const trialCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'StartTrial');
    expect(purchaseCalls.length).toBe(0);
    expect(trialCalls.length).toBe(1);
    expect(trialCalls[0][2].predicted_ltv).toBe(9.99);

    const dataLayer = await page.evaluate(() => (window as any).dataLayer);
    const trialLayer = dataLayer.filter((row: any) => row?.event === 'trial_start');
    expect(trialLayer.length).toBe(1);
    expect(trialLayer[0].predicted_ltv).toBe(9.99);
  });

  test('failed session lookup does not fire Purchase', async ({ page }) => {
    const session = await signInSessionForUser(owner);
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, session);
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

    await page.route('**/api/billing/session-details*', async (route) => {
      await route.fulfill({ status: 500, body: JSON.stringify({ error: 'fail' }) });
    });

    await page.addInitScript(() => {
      document.cookie = 'cookieyes-consent=action:yes,advertisement:yes; path=/';
      (window as any).getCkyConsent = () => ({ categories: { advertisement: true } });
      (window as any).__fbqCalls = [];
      (window as any).fbq = (...args: any[]) => {
        (window as any).__fbqCalls.push(args);
      };
    });

    await page.goto('/payment-confirmed?session_id=cs_live_forbidden_check');
    await page.waitForTimeout(1500);

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls);
    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase');
    expect(purchaseCalls.length).toBe(0);
  });

  test('paid checkout Purchase uses real amount and dataLayer purchase', async ({ page }) => {
    const session = await signInSessionForUser(owner);
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, session);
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
      (window as any).getCkyConsent = () => ({ categories: { advertisement: true } });
      (window as any).__fbqCalls = [];
      (window as any).fbq = (...args: any[]) => {
        (window as any).__fbqCalls.push(args);
      };
      (window as any).dataLayer = [];
    });

    await page.goto('/payment-confirmed?session_id=cs_test_mock_123');
    await page.getByText('Payment confirmed').waitFor();

    const fbqCalls = await page.evaluate(() => (window as any).__fbqCalls);
    const purchaseCalls = fbqCalls.filter((c: any[]) => c[0] === 'track' && c[1] === 'Purchase');
    expect(purchaseCalls.length).toBe(1);
    expect(purchaseCalls[0][2].value).toBe(9.99);
    expect(purchaseCalls[0][3].eventID).toBe('test_order_cs_test_mock_123');

    const dataLayer = await page.evaluate(() => (window as any).dataLayer);
    const purchaseLayer = dataLayer.filter((row: any) => row?.event === 'purchase');
    expect(purchaseLayer.length).toBe(1);
    expect(purchaseLayer[0].value).toBe(9.99);
  });

  test('postMessage from iframe uses an explicit allow-listed target origin', async ({ page }) => {
    const session = await signInSessionForUser(owner);
    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const cookieHeader = encodeSupabaseSessionCookies(storageKey, session);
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
      iframe.id = 'styl-450-iframe';
      iframe.src = '/payment-confirmed?session_id=cs_test_mock_iframe';
      document.body.appendChild(iframe);
    });

    const iframeElement = page.frameLocator('#styl-450-iframe');
    await expect(iframeElement.locator('text=Payment confirmed')).toBeVisible({ timeout: 20000 });

    const captured = await page.evaluate(() => (window as any).__capturedPostMessage || []);
    const purchaseMessage = captured.find(
      (entry: { data: unknown }) =>
        entry.data &&
        typeof entry.data === 'object' &&
        (entry.data as { type?: string }).type === 'STYLEFLO_PURCHASE',
    );
    expect(purchaseMessage).toBeDefined();
    expect(purchaseMessage.targetOrigin).not.toBe('*');
    expect(['https://styleflo.ai', 'https://staging.styleflo.ai']).toContain(purchaseMessage.targetOrigin);
  });
});