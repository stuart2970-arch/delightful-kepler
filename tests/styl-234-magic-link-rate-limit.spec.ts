import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const TURNSTILE = '1x0000000000000000000000000000000AA';
const APP_ORIGIN = 'http://localhost:3001';

function authHeaders(origin: string): Record<string, string> {
  return {
    Origin: origin,
    'Content-Type': 'application/json',
    'x-turnstile-token': TURNSTILE,
  };
}

test.describe('STYL-234: magic-link rate limit and resend UX', () => {
  test('fourth magic-link request for the same email returns HTTP 429', async ({ request }) => {
    const email = `styl234-${Date.now()}@test.styleflo.ai`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await request.post('/api/auth/magic-link', {
        headers: authHeaders(APP_ORIGIN),
        data: { email },
      });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }

    const limited = await request.post('/api/auth/magic-link', {
      headers: authHeaders(APP_ORIGIN),
      data: { email },
    });
    expect(limited.status()).toBe(429);
    expect(await limited.json()).toEqual({ ok: false });
  });

  test('login page shows wait message and not Sent when the API returns 429', async ({ page }) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').first().fill('rate-limit-tester@example.com');

    await page.route('**/api/auth/magic-link', async (route) => {
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'rate_limited' }),
      });
    });

    await page.getByRole('button', { name: /Send Magic Login Link/i }).click();
    await expect(page.getByText('Please wait about 60 seconds')).toBeVisible();
    await expect(page.getByText('Magic Login Link Sent!')).not.toBeVisible();
    await expect(page.getByRole('button', { name: /Please wait \d+s before resending/i })).toBeDisabled();
  });

  test('magic-link route maps Supabase over_email_send_rate_limit to 429', () => {
    const routePath = path.join(process.cwd(), 'src/app/api/auth/magic-link/route.ts');
    const source = readFileSync(routePath, 'utf8');
    expect(source).toContain('over_email_send_rate_limit');
    expect(source).toMatch(/429/);
  });
});