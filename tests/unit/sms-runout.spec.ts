import { test, expect } from '@playwright/test';
import { HIDDEN_PURCHASE_CATEGORIES, isAddonVisibleInPurchaseUi } from '../../src/lib/addons/public-catalogue';
import { assertSystemEmailRecipientAllowed } from '../../src/lib/email/system/guard';
import { BATCH2_SMS_ALLOWANCE_RUNOUT, batch2Templates } from '../../src/lib/email/system/templates/batch-2';
import {
  londonBillingMonth,
  smsCapacityAlert,
  smsRemindersPaused,
  smsRunoutIdempotencyKey,
} from '../../src/lib/sms/sms-runout';

const TENANT = '46800000-0000-4000-8000-000000000468';

test('SMS packs stay visible for purchase', () => {
  expect(HIDDEN_PURCHASE_CATEGORIES.has('sms_pack')).toBe(false);
  expect(HIDDEN_PURCHASE_CATEGORIES.has('voice_pack')).toBe(false);
  expect(isAddonVisibleInPurchaseUi({ category: 'sms_pack' })).toBe(true);
});

test('run-out notice is once per London month and never calls a pack a subscription', () => {
  const winter = new Date('2026-01-15T23:30:00.000Z');
  expect(londonBillingMonth(winter)).toBe('2026-01');
  const summer = new Date('2026-07-31T23:30:00.000Z');
  expect(londonBillingMonth(summer)).toBe('2026-08');
  expect(smsRunoutIdempotencyKey(TENANT, winter)).toBe(`sms:allowance-runout:${TENANT}:2026-01`);
  expect(smsRemindersPaused({ allocated: 100, remaining: 0 })).toBe(true);
  expect(smsRemindersPaused({ allocated: 100, remaining: 1 })).toBe(false);
  expect(smsRemindersPaused({ allocated: 0, remaining: 0 })).toBe(false);
  expect(smsCapacityAlert({ allocated: 100, consumed: 80 })?.alertLevel).toBe('warning');
  expect(smsCapacityAlert({ allocated: 100, consumed: 80 })?.percentUsed).toBe(80);
  expect(smsCapacityAlert({ allocated: 100, consumed: 100 })?.alertLevel).toBe('limit');

  const template = batch2Templates.find((item) => item.key === BATCH2_SMS_ALLOWANCE_RUNOUT);
  expect(template).toBeTruthy();
  const content = template!.render({
    businessName: 'Harbour Salon',
    billingUrl: 'https://staging.styleflo.ai/dashboard?tab=billing',
  });
  const copy = `${content.subject}\n${content.text}`.toLowerCase();
  expect(copy).not.toContain('subscription');
  expect(copy).toContain('one-off');
  expect(copy).toContain('once in each calendar month');
  expect(content.text).toContain('Harbour Salon');
});

test('Playwright owners on test.styleflo.ai can be emailed and strangers cannot', () => {
  const testEnv = { PLAYWRIGHT_TEST: 'true', APP_ENV: 'test' } as NodeJS.ProcessEnv;
  const devEnv = { PLAYWRIGHT_TEST: '', APP_ENV: 'test' } as NodeJS.ProcessEnv;
  expect(assertSystemEmailRecipientAllowed('owner@test.styleflo.ai', testEnv).ok).toBe(true);
  expect(assertSystemEmailRecipientAllowed('owner@test.styleflo.ai', devEnv).ok).toBe(false);
  expect(assertSystemEmailRecipientAllowed('customer@example.com', testEnv).ok).toBe(false);
});
