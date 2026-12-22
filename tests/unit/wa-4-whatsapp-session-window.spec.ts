import { test, expect } from '@playwright/test';
import {
  WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS,
  isWithinWhatsAppCustomerServiceWindow,
  parseWhatsAppInboundAt,
} from '../../src/lib/channels/whatsapp-session-window';

test.describe('WA-4 WhatsApp 24-hour customer service window', () => {
  test('treats a message from the last 24 hours as inside the window', () => {
    const now = new Date('2026-12-22T12:00:00.000Z');
    const recent = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    expect(isWithinWhatsAppCustomerServiceWindow(recent, now)).toBe(true);
  });

  test('treats a message older than 24 hours as outside the window', () => {
    const now = new Date('2026-12-22T12:00:00.000Z');
    const stale = new Date(now.getTime() - WHATSAPP_CUSTOMER_SERVICE_WINDOW_MS - 1000);
    expect(isWithinWhatsAppCustomerServiceWindow(stale, now)).toBe(false);
  });

  test('parses Meta unix-second timestamps', () => {
    const parsed = parseWhatsAppInboundAt('1766404800');
    expect(parsed.toISOString()).toBe('2025-12-22T12:00:00.000Z');
  });
});
