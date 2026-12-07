import { test, expect } from '@playwright/test';
import {
  buildFrameAncestorsDirective,
  buildSecurityTxtBody,
} from '../src/lib/security/security-headers';

test.describe('STYL-341 / STYL-352 / STYL-343: app security headers, security.txt, health', () => {
  test('production frame-ancestors allow styleflo.ai embed but not Firebase preview wildcards', () => {
    const prod = buildFrameAncestorsDirective(
      { isStaging: false, isProductionApp: true },
      'default',
    );
    expect(prod).toMatch(/^frame-ancestors /);
    expect(prod).toContain('https://styleflo.ai');
    expect(prod).toContain('https://*.styleflo.ai');
    expect(prod).not.toContain('hosted.app');
    expect(prod).not.toContain('web.app');

    const staging = buildFrameAncestorsDirective(
      { isStaging: true, isProductionApp: false },
      'default',
    );
    expect(staging).toContain('https://staging.styleflo.ai');
    expect(staging).toContain('https://*.hosted.app');
    expect(staging).toContain('https://*.web.app');

    const widgetBridge = buildFrameAncestorsDirective(
      { isStaging: false, isProductionApp: true },
      'widgetBridge',
    );
    expect(widgetBridge).toBe('frame-ancestors *');
  });

  test('app responses omit x-powered-by and keep turnstile bridge embeddable', async ({ request }) => {
    const home = await request.get('/');
    expect(home.headers()['x-powered-by']).toBeUndefined();

    const login = await request.get('/login');
    const loginCsp = login.headers()['content-security-policy'] || '';
    expect(loginCsp).toContain('https://styleflo.ai');
    expect(loginCsp).toContain('https://*.styleflo.ai');

    const turnstile = await request.get('/turnstile.html');
    expect(turnstile.headers()['content-security-policy']).toContain('frame-ancestors *');
  });

  test('security.txt is served with contact and expiry', async ({ request }) => {
    const res = await request.get('/.well-known/security.txt');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type'] || '').toContain('text/plain');
    const text = await res.text();
    expect(text).toContain('Contact: mailto:security@styleflo.ai');
    expect(text).toMatch(/^Expires: /m);
    expect(buildSecurityTxtBody()).toContain('security@styleflo.ai');
  });

  test('GET /api/health returns ok without leaking secrets', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ status: 'ok' });
    const raw = JSON.stringify(body);
    expect(raw).not.toMatch(/sk_|eyJ|supabase|postgres/i);
  });
});