import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const floChatBotId = '9825855e-d478-443f-b75c-6c0d77039ca6';

async function mountFloChat(page: Page) {
  await page.evaluate((id: string) => {
    const win = window as Window & { __STYLEFLO_TEST_TURNSTILE_TOKEN__?: string; __STYLEFLO_MOCK_VAPI__?: boolean };
    win.__STYLEFLO_TEST_TURNSTILE_TOKEN__ = '1x0000000000000000000000000000000AA';
    win.__STYLEFLO_MOCK_VAPI__ = true;
    const script = document.createElement('script');
    script.src = '/widget.js';
    script.setAttribute('data-bot-id', id);
    document.body.appendChild(script);
  }, floChatBotId);

  const host = page.locator('#styleflo-chat-widget');
  await expect(host).toBeAttached({ timeout: 15000 });
  await host.locator('#styleflo-menu-chat').evaluate((btn: HTMLButtonElement) => btn.click());
  return host;
}

test.describe('STYL-365: optional email before chat', () => {
  test('FloChat pre-chat gate asks for name only, not email', async ({ page }) => {
    await page.goto('/login');
    const host = await mountFloChat(page);

    const onboarding = host.locator('#styleflo-onboarding');
    await expect(onboarding).toBeVisible({ timeout: 10000 });
    await expect(onboarding).toContainText('Please enter your name to start chatting.');
    await expect(host.locator('#styleflo-onboarding-email')).toHaveCount(0);
  });

  test('chat stream starts without clientEmail; booking prompt still asks for email', async ({ page }) => {
    await page.goto('/login');

    let streamBody: Record<string, unknown> | null = null;
    page.on('request', (req) => {
      if (!req.url().includes('/api/chat/stream') || req.method() !== 'POST') return;
      try {
        streamBody = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
      } catch {
        streamBody = null;
      }
    });

    const host = await mountFloChat(page);
    await host.locator('#styleflo-onboarding-name').fill('No Email Visitor');
    await host.locator('#styleflo-disclaimer-accept').check();
    await host.locator('#styleflo-onboarding-submit-btn').click();

    await expect(host.locator('#styleflo-chat-form')).toBeVisible({ timeout: 15000 });
    await host.locator('#styleflo-input').fill('I want to book an appointment');
    await host.locator('#styleflo-chat-form').evaluate((form: HTMLFormElement) => form.requestSubmit());

    await expect.poll(() => streamBody, { timeout: 15000 }).not.toBeNull();
    expect(streamBody?.clientEmail).toBeFalsy();
    expect(String(streamBody?.clientName || '')).toContain('No');
    expect(String(streamBody?.clientName || '')).not.toContain('@');

    const routeSource = readFileSync(path.join(process.cwd(), 'src/app/api/chat/stream/route.ts'), 'utf8');
    expect(routeSource).toMatch(/collect their name, email address AND mobile phone number before booking/i);
    expect(routeSource).toContain('formatQuickConfirmBookingTag');
    expect(routeSource).toContain("action === 'confirm_booking'");
  });
});