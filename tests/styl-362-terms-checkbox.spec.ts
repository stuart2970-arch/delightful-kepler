import { test, expect, type Page } from '@playwright/test';

const homepageBotId = '9825855e-d478-443f-b75c-6c0d77039ca6';

async function mountWidgetAndOpen(page: Page, botId: string) {
  await page.evaluate((id: string) => {
    const win = window as Window & { __STYLEFLO_TEST_TURNSTILE_TOKEN__?: string; __STYLEFLO_MOCK_VAPI__?: boolean };
    win.__STYLEFLO_TEST_TURNSTILE_TOKEN__ = '1x0000000000000000000000000000000AA';
    win.__STYLEFLO_MOCK_VAPI__ = true;
    const script = document.createElement('script');
    script.src = '/widget.js';
    script.setAttribute('data-bot-id', id);
    document.body.appendChild(script);
  }, botId);

  const host = page.locator('#styleflo-chat-widget');
  await expect(host).toBeAttached({ timeout: 15000 });
  const menuChat = host.locator('#styleflo-menu-chat');
  await expect(menuChat).toBeAttached({ timeout: 10000 });
  await menuChat.evaluate((btn: HTMLButtonElement) => btn.click());
  return host;
}

test.describe('STYL-362: pre-chat Terms checkbox hit targets', () => {
  test('direct click, label click, and keyboard toggle the checkbox', async ({ page }) => {
    await page.goto('/login');
    const host = await mountWidgetAndOpen(page, homepageBotId);

    const nameInput = host.locator('#styleflo-onboarding-name');
    const termsCheckbox = host.locator('#styleflo-disclaimer-accept');
    const termsLabel = host.locator('#styleflo-disclaimer-accept-label');
    const submitBtn = host.locator('#styleflo-onboarding-submit-btn');

    await nameInput.fill('Terms Tester');
    await expect(submitBtn).toBeDisabled();

    await termsCheckbox.click({ position: { x: 6, y: 6 } });
    await expect(termsCheckbox).toBeChecked();
    await expect(submitBtn).toBeEnabled();

    await termsCheckbox.click({ position: { x: 6, y: 6 } });
    await expect(termsCheckbox).not.toBeChecked();
    await expect(submitBtn).toBeDisabled();

    await termsLabel.click();
    await expect(termsCheckbox).toBeChecked();

    await termsCheckbox.focus();
    await page.keyboard.press('Space');
    await expect(termsCheckbox).not.toBeChecked();
    await page.keyboard.press('Space');
    await expect(termsCheckbox).toBeChecked();
    await expect(submitBtn).toBeEnabled();
  });

  test('hidden Turnstile iframe does not block checkbox clicks', async ({ page }) => {
    await page.route('**/turnstile.html**', async (route) => {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body><div id="cf" style="width:300px;height:70px;background:#eee"></div></body></html>`,
      });
    });

    await page.goto('/login');
    const host = await mountWidgetAndOpen(page, homepageBotId);

    await expect
      .poll(async () => page.evaluate(() => {
        const root = document.getElementById('styleflo-chat-widget')?.shadowRoot;
        return Boolean(root?.querySelector('#styleflo-turnstile-frame'));
      }), { timeout: 10000 })
      .toBe(true);

    await host.locator('#styleflo-onboarding-name').fill('Overlay Tester');
    const termsCheckbox = host.locator('#styleflo-disclaimer-accept');
    await termsCheckbox.click({ position: { x: 6, y: 6 } });
    await expect(termsCheckbox).toBeChecked();
  });
});