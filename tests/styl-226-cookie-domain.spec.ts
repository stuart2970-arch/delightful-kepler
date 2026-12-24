import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveSsoCookieDomain } from '../src/lib/env/cookie-domain';

const root = process.cwd();
const UNANSWERED = 'action:';
const ACCEPTED = 'consentid:staging-accepted,action:yes,necessary:yes,advertisement:yes';
const PLAYWRIGHT_INTERPOLATION = '${JSON.stringify(process.env.PLAYWRIGHT_TEST === \'true\')}';

type CookieRecord = { name: string; value: string; domain?: string };

const extractCookieYesLoaderSource = (): string => {
  const src = readFileSync(join(root, 'src/app/layout.tsx'), 'utf8');
  const marker = 'id="cookieyes-conditional-loader"';
  const markerAt = src.indexOf(marker);
  expect(markerAt, 'cookieyes-conditional-loader missing from layout.tsx').toBeGreaterThan(-1);
  const htmlAt = src.indexOf('__html:', markerAt);
  const openTick = src.indexOf('`', htmlAt);
  const closeTick = src.indexOf('`', openTick + 1);
  expect(openTick).toBeGreaterThan(-1);
  expect(closeTick).toBeGreaterThan(openTick);
  return src.slice(openTick + 1, closeTick);
};

const runCookieYesLoader = (options: {
  hostname: string;
  isTopWindow: boolean;
  playwrightTest: boolean;
  readyState?: 'loading' | 'complete';
  cookies: CookieRecord[];
}): {
  cookies: CookieRecord[];
  appendedScriptIds: string[];
  listeners: Record<string, Array<() => void>>;
} => {
  const store: CookieRecord[] = options.cookies.map((cookie) => ({ ...cookie }));
  const listeners: Record<string, Array<() => void>> = {};
  const appendedScriptIds: string[] = [];
  const windowRef: { self?: unknown; top?: unknown } = {};
  if (options.isTopWindow) {
    windowRef.self = windowRef;
    windowRef.top = windowRef;
  } else {
    windowRef.self = {};
    windowRef.top = windowRef;
  }

  const document = {
    readyState: options.readyState ?? 'complete',
    head: {
      appendChild: (el: { id?: string }) => {
        if (el.id) appendedScriptIds.push(el.id);
      },
    },
    createElement: (tag: string) => ({
      tagName: tag,
      id: '',
      type: '',
      src: '',
    }),
    addEventListener: (name: string, fn: () => void) => {
      listeners[name] = listeners[name] || [];
      listeners[name].push(fn);
    },
    get cookie() {
      return store.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
    },
    set cookie(assignment: string) {
      const parts = assignment.split(';').map((part) => part.trim());
      const nameValue = parts[0] || '';
      const eq = nameValue.indexOf('=');
      const name = nameValue.slice(0, eq);
      const value = nameValue.slice(eq + 1);
      const domainPart = parts.find((part) => part.toLowerCase().startsWith('domain='));
      const domain = domainPart ? domainPart.slice('domain='.length) : undefined;
      const idx = store.findIndex((cookie) => cookie.name === name && cookie.domain === domain);
      const next = { name, value, domain };
      if (idx >= 0) store[idx] = next;
      else store.push(next);
    },
  };

  const windowObj = {
    ...windowRef,
    location: { hostname: options.hostname },
  };

  const interpolated = extractCookieYesLoaderSource().replaceAll(
    PLAYWRIGHT_INTERPOLATION,
    JSON.stringify(options.playwrightTest),
  );
  const script = new Function('window', 'document', interpolated);
  script(windowObj, document);

  return { cookies: store, appendedScriptIds, listeners };
};

test.describe('STYL-226: host-only auth cookies on staging', () => {
  test('proxy.ts has a staging host-only cookie branch', () => {
    const src = readFileSync(join(root, 'src/proxy.ts'), 'utf8');
    expect(src).toContain('resolveSsoCookieDomain');
    expect(src).toMatch(/styleflo_sso_token/);
  });

  test('resolveSsoCookieDomain omits Domain on staging', () => {
    expect(
      resolveSsoCookieDomain({
        appEnv: 'staging',
        hostname: 'staging.styleflo.ai',
      }),
    ).toBeUndefined();
    expect(
      resolveSsoCookieDomain({
        hostname: 'staging.styleflo.ai',
        nodeEnv: 'production',
      }),
    ).toBeUndefined();
    expect(
      resolveSsoCookieDomain({
        appEnv: 'production',
        hostname: 'app.styleflo.ai',
        nodeEnv: 'production',
      }),
    ).toBe('.styleflo.ai');
    expect(
      resolveSsoCookieDomain({
        appEnv: 'development',
        hostname: 'localhost',
        nodeEnv: 'development',
      }),
    ).toBe('.styleflo.test');
  });

  test('requests through the local app never set Domain=.styleflo.ai on the SSO cookie', async ({ request }) => {
    const res = await request.get('/login');
    const raw = res.headers()['set-cookie'] || '';
    const cookies = Array.isArray(raw) ? raw : [raw];
    for (const cookie of cookies) {
      if (!cookie.toLowerCase().includes('styleflo_sso_token')) continue;
      expect(cookie).not.toMatch(/domain=\.styleflo\.ai/i);
    }
  });
});

test.describe('CookieYes syncConsentCookie: staging skip vs production/iframe', () => {
  test('layout keeps the top-window iframe guard and PLAYWRIGHT_TEST skip', () => {
    const src = readFileSync(join(root, 'src/app/layout.tsx'), 'utf8');
    const loader = extractCookieYesLoaderSource();
    expect(src).toContain('id="cookieyes-conditional-loader"');
    expect(loader).toContain('isTopWindow = (window.self === window.top)');
    expect(loader).toContain('if (isTopWindow && !');
    expect(src).toContain("process.env.PLAYWRIGHT_TEST === 'true'");
    expect(loader).toContain("host === 'staging.styleflo.ai' || host.indexOf('staging.') === 0");
    expect(loader).toContain('if (!isStagingHost)');
    expect(loader).toContain('function syncConsentCookie()');
    expect(loader).toContain("'; domain=.styleflo.ai; path=/; max-age=31536000; SameSite=Lax; Secure'");
    expect(loader).toContain("document.addEventListener('cookieyes_consent_update', syncConsentCookie)");
    expect(loader).toContain("document.addEventListener('DOMContentLoaded', syncConsentCookie)");
    expect(loader).not.toMatch(/document\.cookie\s*=\s*['"]cookieyes-consent=;?\s*expires=/i);
  });

  test('staging.styleflo.ai does not overwrite an accepted host-only cookie with an unanswered .styleflo.ai cookie', () => {
    const result = runCookieYesLoader({
      hostname: 'staging.styleflo.ai',
      isTopWindow: true,
      playwrightTest: false,
      cookies: [
        { name: 'cookieyes-consent', value: UNANSWERED, domain: '.styleflo.ai' },
        { name: 'cookieyes-consent', value: ACCEPTED },
      ],
    });

    expect(result.appendedScriptIds).toEqual(['cookieyes']);
    expect(result.listeners.cookieyes_consent_update || []).toHaveLength(0);
    expect(result.listeners.DOMContentLoaded || []).toHaveLength(0);

    const hostOnly = result.cookies.find((cookie) => cookie.name === 'cookieyes-consent' && !cookie.domain);
    const parentDomain = result.cookies.find(
      (cookie) => cookie.name === 'cookieyes-consent' && cookie.domain === '.styleflo.ai',
    );
    expect(hostOnly?.value).toBe(ACCEPTED);
    expect(parentDomain?.value).toBe(UNANSWERED);
  });

  test('staging.* hosts skip syncConsentCookie and leave the .styleflo.ai cookie untouched', () => {
    const result = runCookieYesLoader({
      hostname: 'staging.preview.styleflo.ai',
      isTopWindow: true,
      playwrightTest: false,
      cookies: [
        { name: 'cookieyes-consent', value: UNANSWERED, domain: '.styleflo.ai' },
        { name: 'cookieyes-consent', value: ACCEPTED },
      ],
    });

    expect(result.appendedScriptIds).toEqual(['cookieyes']);
    expect(result.listeners.cookieyes_consent_update || []).toHaveLength(0);
    expect(result.cookies.find((cookie) => !cookie.domain)?.value).toBe(ACCEPTED);
    expect(result.cookies.find((cookie) => cookie.domain === '.styleflo.ai')?.value).toBe(UNANSWERED);
  });

  test('app.styleflo.ai still syncs the first cookieyes-consent onto domain=.styleflo.ai', () => {
    const result = runCookieYesLoader({
      hostname: 'app.styleflo.ai',
      isTopWindow: true,
      playwrightTest: false,
      cookies: [{ name: 'cookieyes-consent', value: ACCEPTED }],
    });

    expect(result.appendedScriptIds).toEqual(['cookieyes']);
    expect(result.listeners.cookieyes_consent_update).toHaveLength(1);
    const synced = result.cookies.find((cookie) => cookie.domain === '.styleflo.ai');
    expect(synced?.value).toBe(ACCEPTED);
  });

  test('iframes (window.self !== window.top) never load CookieYes or attach sync listeners', () => {
    const result = runCookieYesLoader({
      hostname: 'staging.styleflo.ai',
      isTopWindow: false,
      playwrightTest: false,
      cookies: [{ name: 'cookieyes-consent', value: ACCEPTED }],
    });

    expect(result.appendedScriptIds).toEqual([]);
    expect(result.listeners.cookieyes_consent_update || []).toHaveLength(0);
    expect(result.cookies).toEqual([{ name: 'cookieyes-consent', value: ACCEPTED }]);
  });

  test('PLAYWRIGHT_TEST=true skips CookieYes load the same way CI does', () => {
    const result = runCookieYesLoader({
      hostname: 'staging.styleflo.ai',
      isTopWindow: true,
      playwrightTest: true,
      cookies: [
        { name: 'cookieyes-consent', value: UNANSWERED, domain: '.styleflo.ai' },
        { name: 'cookieyes-consent', value: ACCEPTED },
      ],
    });

    expect(result.appendedScriptIds).toEqual([]);
    expect(result.listeners.cookieyes_consent_update || []).toHaveLength(0);
    expect(result.cookies.find((cookie) => !cookie.domain)?.value).toBe(ACCEPTED);
  });

  test('rendered dashboard HTML keeps the iframe guard and does not inject #cookieyes under PLAYWRIGHT_TEST', async ({
    page,
  }) => {
    await page.goto('/login');
    const loader = page.locator('#cookieyes-conditional-loader');
    await expect(loader).toHaveCount(1);
    const source = await loader.evaluate((el) => el.textContent || '');
    expect(source).toContain('window.self === window.top');
    expect(source).toContain('isStagingHost');
    expect(source).toMatch(/isTopWindow && !true/);
    await expect(page.locator('#cookieyes')).toHaveCount(0);
  });
});
