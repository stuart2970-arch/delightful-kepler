import { test, expect } from '@playwright/test';
import {
  BATCH2_SMS_ALLOWANCE_WARNING,
  BATCH2_VOICE_MINUTES_WARNING,
  batch2Templates,
} from '../../src/lib/email/system/templates/batch-2';
import { SMS_USAGE_FEATURE_ID, VOICE_USAGE_FEATURE_ID } from '../../src/lib/entitlements';
import { smsRunoutPeriodKey } from '../../src/lib/sms/sms-runout';
import { usageThresholdIdempotencyKey } from '../../src/lib/usage-threshold-notify';
import { isVoiceAutoTopupExecutionAvailable } from '../../src/lib/voice/voice-auto-topup-offer';

const TENANT = '46800000-0000-4000-8000-000000000468';

test('usage threshold idempotency keys include allocated totals', () => {
  const winter = new Date('2026-01-15T12:00:00.000Z');
  const period = smsRunoutPeriodKey(120, winter);
  expect(period).toBe('2026-01:120');
  expect(
    usageThresholdIdempotencyKey({
      featureId: SMS_USAGE_FEATURE_ID,
      level: 'warning',
      tenantId: TENANT,
      periodKey: period,
    }),
  ).toBe(`usage:${SMS_USAGE_FEATURE_ID}:warning:${TENANT}:${period}`);
  expect(
    usageThresholdIdempotencyKey({
      featureId: VOICE_USAGE_FEATURE_ID,
      level: 'limit',
      tenantId: TENANT,
      periodKey: smsRunoutPeriodKey(40, winter),
    }),
  ).toContain('voice_minutes');
});

test('SMS 80% email uses approved subject and no subscription wording', () => {
  const template = batch2Templates.find((item) => item.key === BATCH2_SMS_ALLOWANCE_WARNING);
  expect(template).toBeTruthy();
  const content = template!.render({
    businessName: 'Harbour Salon',
    billingUrl: 'https://staging.styleflo.ai/dashboard?tab=billing',
    used: '80',
    total: '100',
  });
  expect(content.subject).toBe("You've used 80% of your StyleFlo texts");
  const copy = `${content.subject}\n${content.text}`.toLowerCase();
  expect(copy).toContain('auto top-up');
  expect(copy).not.toContain('subscription');
});

test('voice 80% email omits auto top-up line until STYL-475', () => {
  expect(isVoiceAutoTopupExecutionAvailable()).toBe(false);
  const template = batch2Templates.find((item) => item.key === BATCH2_VOICE_MINUTES_WARNING);
  expect(template).toBeTruthy();
  const without = template!.render({
    businessName: 'Harbour Salon',
    billingUrl: 'https://staging.styleflo.ai/dashboard?tab=billing',
    used: '16',
    total: '20',
    showVoiceAutoTopupOffer: 'false',
  });
  expect(without.text).not.toContain('auto top-up');
  const withLine = template!.render({
    businessName: 'Harbour Salon',
    billingUrl: 'https://staging.styleflo.ai/dashboard?tab=billing',
    used: '16',
    total: '20',
    showVoiceAutoTopupOffer: 'true',
  });
  expect(withLine.text).toContain('auto top-up, so a new pack is bought for you before your minutes run out');
});