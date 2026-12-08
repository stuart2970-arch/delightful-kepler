import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { createRequire } from 'node:module';
import path from 'node:path';
import { resolveSupabaseAuthStorageKey } from '@/lib/auth/supabase-ssr-cookies';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { createChunks } = require('@supabase/ssr/dist/main/utils/chunker.js') as {
  createChunks: (key: string, value: string) => { name: string; value: string }[];
};
const { stringToBase64URL } = require('@supabase/ssr/dist/main/utils/base64url.js') as {
  stringToBase64URL: (value: string) => string;
};

const appBaseUrl = (process.env.PROD_SMOKE_APP_URL || 'https://app.styleflo.ai').replace(/\/$/, '');
const marketingSiteUrl = (process.env.PROD_SMOKE_SITE_URL || 'https://styleflo.ai').replace(/\/$/, '');

const supabaseUrl = process.env.PROD_SMOKE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey =
  process.env.PROD_SMOKE_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

/**
 * STYL-372: lean read-only production smoke. No Turnstile UI, bookings, payments, or outbound email.
 */
test.describe('STYL-372 production smoke (read-only)', () => {
  test('app home, login and register return 200', async ({ request }) => {
    for (const path of ['/', '/login', '/register']) {
      const response = await request.get(`${appBaseUrl}${path}`, { maxRedirects: 5 });
      expect(response.status(), path).toBe(200);
    }
  });

  test('marketing site returns 200', async ({ request }) => {
    const response = await request.get(marketingSiteUrl, { maxRedirects: 5 });
    expect(response.status()).toBe(200);
  });

  test('signed-out APIs return 401', async ({ request }) => {
    const probes: Array<{ method: 'get' | 'post' | 'patch'; path: string; data?: object }> = [
      { method: 'get', path: '/api/billing/account' },
      { method: 'get', path: '/api/conversations' },
      { method: 'patch', path: '/api/tenants/settings', data: { domain: 'prod-smoke-probe.example' } },
      {
        method: 'post',
        path: '/api/chat/stream',
        data: { message: 'probe', chatbotId: 'e0000000-0000-0000-0000-000000000001', sessionId: 'prod-smoke' },
      },
    ];

    for (const probe of probes) {
      const url = `${appBaseUrl}${probe.path}`;
      const response =
        probe.method === 'get'
          ? await request.get(url)
          : probe.method === 'patch'
            ? await request.patch(url, { data: probe.data })
            : await request.post(url, { data: probe.data });
      expect(response.status(), probe.path).toBe(401);
    }
  });

  test('dashboard renders for the prod smoke test account', async ({ page }) => {
    test.skip(
      !process.env.PROD_SMOKE_EMAIL || !process.env.PROD_SMOKE_PASSWORD || !supabaseUrl || !supabaseAnonKey,
      'Set PROD_SMOKE_EMAIL, PROD_SMOKE_PASSWORD, and prod Supabase URL/anon key',
    );

    const anon = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: loginData, error: loginError } = await anon.auth.signInWithPassword({
      email: process.env.PROD_SMOKE_EMAIL!,
      password: process.env.PROD_SMOKE_PASSWORD!,
    });
    expect(loginError).toBeNull();
    expect(loginData.session?.access_token).toBeTruthy();

    const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
    const stored = {
      access_token: loginData.session!.access_token,
      refresh_token: loginData.session!.refresh_token,
      expires_in: loginData.session!.expires_in,
      expires_at: loginData.session!.expires_at,
      token_type: loginData.session!.token_type,
      user: loginData.session!.user,
    };
    const encoded = `base64-${stringToBase64URL(JSON.stringify(stored))}`;
    const chunks = createChunks(storageKey, encoded);
    const appHost = new URL(appBaseUrl).hostname;
    await page.context().addCookies(
      chunks.map((chunk) => ({
        name: chunk.name,
        value: chunk.value,
        domain: appHost,
        path: '/',
        secure: true,
        sameSite: 'Lax' as const,
      })),
    );

    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30000 });
    await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 30000 });
  });
});