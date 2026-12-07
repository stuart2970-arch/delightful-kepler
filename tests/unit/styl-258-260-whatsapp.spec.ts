import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import {
  STARTER_TEMPLATES_EN_GB,
  starterTemplateBodyHasEdgeVariable,
} from '@/lib/whatsapp-starter-templates';
import {
  canMarkWhatsAppConnected,
  resolveWhatsAppRegistrationPin,
} from '@/lib/whatsapp-onboard';

const BOOKING_LINK_BODY =
  'Hi {{1}}, thanks for reaching out to {{2}}! You can view our services and book online anytime here: {{3}} See you soon!';

test.describe('STYL-258 WhatsApp onboard hardening', () => {
  test('reuses a valid stored PIN and generates a new one when missing or invalid', () => {
    const decrypt = (enc: string) => (enc === 'stored' ? '482910' : '');

    expect(resolveWhatsAppRegistrationPin('stored', decrypt)).toBe('482910');
    expect(resolveWhatsAppRegistrationPin(null, decrypt)).toMatch(/^\d{6}$/);
    expect(resolveWhatsAppRegistrationPin('stored', () => 'abc')).toMatch(/^\d{6}$/);
    expect(resolveWhatsAppRegistrationPin('stored', () => {
      throw new Error('decrypt failed');
    })).toMatch(/^\d{6}$/);
  });

  test('only marks connected when subscribe and register both succeed', () => {
    expect(canMarkWhatsAppConnected({ success: true }, { success: true })).toBe(true);
    expect(canMarkWhatsAppConnected({ success: false }, { success: true })).toBe(false);
    expect(canMarkWhatsAppConnected({ success: true }, { success: false })).toBe(false);
  });

  test('onboard route returns errors and avoids connected status on Meta step failure', () => {
    const routePath = path.resolve(__dirname, '../../src/app/api/whatsapp/onboard/route.ts');
    const src = fs.readFileSync(routePath, 'utf8');

    expect(src).toContain('resolveWhatsAppRegistrationPin');
    expect(src).toContain('canMarkWhatsAppConnected');
    expect(src).toContain("if (!subscribeResult.success)");
    expect(src).toContain("if (!registerResult.success)");
    expect(src).not.toContain("console.warn('[WhatsApp Onboard] App subscription returned warning:'");
    expect(src).not.toContain("console.warn('[WhatsApp Onboard] Phone registration warning:'");
    expect(src).toContain("status: 'connected'");
    expect(src).toContain("persistPartialOnboardFailure");
  });
});

test.describe('STYL-260 WhatsApp starter template edges', () => {
  test('booking_link ends with fixed text after the URL variable', () => {
    const booking = STARTER_TEMPLATES_EN_GB.find((item) => item.name === 'booking_link');
    const body = booking?.components.find((item) => item.type === 'BODY');
    expect(body?.text).toBe(BOOKING_LINK_BODY);
    expect(body?.text?.endsWith('See you soon!')).toBe(true);
    expect(body?.example?.body_text).toEqual([['Sarah', 'StyleFlo', 'https://styleflo.ai/book']]);
  });

  test('no starter template body starts or ends on a positional variable', () => {
    for (const template of STARTER_TEMPLATES_EN_GB) {
      const body = template.components.find((item) => item.type === 'BODY');
      expect(body, template.name).toBeTruthy();
      expect(starterTemplateBodyHasEdgeVariable(body!.text), template.name).toBe(false);
    }
  });
});