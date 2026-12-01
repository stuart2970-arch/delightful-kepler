import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  TURNSTILE_OVERLAY_FALLBACK_MS,
  TURNSTILE_TRANSIENT_SURFACE_MS,
} from '../src/widget/turnstile-bridge';

const root = process.cwd();
const ALWAYS_PASS_SITE_KEY = '1x00000000000000000000AA';

function read(rel: string) {
  return readFileSync(join(root, rel), 'utf8');
}

async function loadWidget(page: import('@playwright/test').Page, botId: string) {
  await page.route('**/api/config/public', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ turnstileSiteKey: ALWAYS_PASS_SITE_KEY }),
    });
  });

  await page.route('**/api/chatbots/**', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        name: 'Fallback bot',
        primaryColor: '#260475',
        voiceEnabled: false,
        requireClientName: true,
        termsVersion: '1.0',
      }),
    });
  });

    await page.goto('/login');
    await page.evaluate(() => {
      (window as Window & { __stylefloResetTicks?: number }).__stylefloResetTicks = 0;
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'STYLEFLO_RESET_COUNT_TICK') {
          const win = window as Window & { __stylefloResetTicks?: number };
          win.__stylefloResetTicks = (win.__stylefloResetTicks || 0) + 1;
        }
      });
    });
    await page.evaluate((id) => {
      localStorage.clear();
      sessionStorage.clear();
      const script = document.createElement('script');
      script.src = '/widget.js';
      script.setAttribute('data-bot-id', id);
      document.body.appendChild(script);
    }, botId);
}

async function readRetryState(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const root = document.getElementById('styleflo-chat-widget')?.shadowRoot;
    const overlay = root?.querySelector('#styleflo-turnstile-overlay') as HTMLElement | null;
    const retry = root?.querySelector('#styleflo-turnstile-retry-btn') as HTMLButtonElement | null;
    return {
      opacity: overlay ? getComputedStyle(overlay).opacity : '',
      retryDisplay: retry?.style.display || '',
      retryText: retry?.textContent || '',
    };
  });
}

test.describe('Turnstile always appearance and early fallback', () => {
  test('turnstile.html renders with appearance always and early transient surface', () => {
    const html = read('public/turnstile.html');
    expect(html).toContain("appearance: 'always'");
    expect(html).toContain('TRANSIENT_SURFACE_MS');
    expect(html).toContain('transient: transientOnly ? true : undefined');
  });

  test('overlay fallback shows retry control around 9s without waiting for timeout', async ({ page }) => {
    test.setTimeout(60_000);
    const botId = 'a0a0a0a0-a0a0-a0a0-a0a0-a0a0a0a0a0a0';

    await page.route('**/turnstile.html**', async (route) => {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body><script>
          /* Never completes — parent should still reveal retry at fallback. */
        </script></body></html>`,
      });
    });

    await loadWidget(page, botId);

    const host = page.locator('#styleflo-chat-widget');
    await expect(host).toBeAttached({ timeout: 15000 });
    await host.locator('button').first().click();
    await host.locator('#styleflo-onboarding-name').fill('Slow User');
    await host.locator('#styleflo-disclaimer-accept').check();
    await host.locator('#styleflo-onboarding-submit-btn').click();

    await page.waitForTimeout(TURNSTILE_OVERLAY_FALLBACK_MS + 800);

    const state = await readRetryState(page);
    expect(state.opacity).toBe('1');
    expect(state.retryDisplay).toBe('block');
  });

  test('transient 600* surfaces with code around 10s while token wait continues', async ({ page }) => {
    test.setTimeout(60_000);
    const botId = 'b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1';
    await page.route('**/turnstile.html**', async (route) => {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body><script>
          function target() {
            try {
              var p = new URLSearchParams(location.search).get('parent_origin');
              if (p) return p;
              return document.referrer ? new URL(document.referrer).origin : '*';
            } catch (e) { return '*'; }
          }
          window.addEventListener('message', function (event) {
            if (event.source !== window.parent) return;
            if (event.data && event.data.type === 'STYLEFLO_RESET_TURNSTILE') {
              parent.postMessage({
                type: 'STYLEFLO_TURNSTILE_ERROR',
                code: '600010',
                transient: true
              }, target());
            }
          });
        </script></body></html>`,
      });
    });

    await page.route('**/api/chat/public-init', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessionToken: 'sess',
          sessionId: 'sid',
          expiresInSeconds: 3600,
        }),
      });
    });

    await loadWidget(page, botId);

    const host = page.locator('#styleflo-chat-widget');
    await expect(host).toBeAttached({ timeout: 15000 });
    await host.locator('button').first().click();
    await host.locator('#styleflo-onboarding-name').fill('Six Hundred');
    await host.locator('#styleflo-disclaimer-accept').check();
    await host.locator('#styleflo-onboarding-submit-btn').click();

    await expect
      .poll(async () => (await readRetryState(page)).retryText, {
        timeout: 15000,
      })
      .toContain('600010');

    await expect(host.locator('#styleflo-gate-error')).toBeHidden();
  });

  test('bridge avoids a second gate reset when the challenge is already primed', () => {
    const bridge = read('src/widget/turnstile-bridge.ts');
    expect(bridge).toContain('challengePrimed');
    expect(bridge).toContain('!this.challengePrimed');
    expect(bridge).toContain('if (this.inflight || this.widgetRunActive) return');
    expect(bridge).not.toMatch(/if \(this\.widgetRunActive\) \{\s*this\.postResetToIframe\(\)/);
  });
});