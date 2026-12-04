import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Stripe from 'stripe';
import { checkoutContinuePath, isSafeRelativeAppPath } from '@/lib/auth/safe-redirect';
import {
  clientStripePriceIds,
  isCheckoutPlanKey,
  loadAllowlistedStripePriceIds,
} from '@/lib/billing/checkout-price-allowlist';
import { handleStripeBillingEvent } from '@/lib/billing/process-stripe-webhook';
import {
  STRIPE_WEBHOOK_TOLERANCE_SECONDS,
  parseStripeWebhookEvent,
} from '@/lib/env/stripe-webhook';
import { POST as twilioSmsPost } from '@/app/api/webhooks/twilio/sms/route';
import { POST as twilioVoicePost } from '@/app/api/webhooks/twilio/voice/route';
import twilio from 'twilio';

const root = process.cwd();
const SECRET = 'whsec_security_hardening_test';

function unsignedEnv(appEnv: string | undefined): NodeJS.ProcessEnv {
  return {
    APP_ENV: appEnv,
    NODE_ENV: 'development',
    PLAYWRIGHT_TEST: 'false',
  };
}

test.describe('checkout redirect and price allow-list', () => {
  test('login next keeps a same-origin checkout path and drops tenant and email', () => {
    const path = checkoutContinuePath(
      'http://localhost:3001/api/billing/checkout?plan=foundation&tenant_id=other-tenant&customerEmail=person@example.com&return_url=/payment-confirmed',
    );
    expect(path.startsWith('/api/billing/checkout?')).toBe(true);
    expect(path).toContain('plan=foundation');
    expect(path).toContain('return_url=%2Fpayment-confirmed');
    expect(path).not.toContain('tenant_id');
    expect(path).not.toContain('customerEmail');
    expect(path).not.toContain('person@example.com');
    expect(isSafeRelativeAppPath(path)).toBe(true);
  });

  test('rejects off-site login next values', () => {
    expect(isSafeRelativeAppPath('https://evil.example/phish')).toBe(false);
    expect(isSafeRelativeAppPath('//evil.example')).toBe(false);
    expect(isSafeRelativeAppPath('/\\evil.example')).toBe(false);
    expect(isSafeRelativeAppPath('/%2f%2fevil.example')).toBe(false);
    expect(isSafeRelativeAppPath('/dashboard')).toBe(true);
  });

  test('plan keys are allow-listed and arbitrary Stripe price ids are not', async () => {
    expect(isCheckoutPlanKey('foundation')).toBe(true);
    expect(isCheckoutPlanKey('price_123')).toBe(false);
    expect(clientStripePriceIds({ priceId: 'foundation', addonPriceIds: ['price_addon'] })).toEqual(['price_addon']);
    expect(clientStripePriceIds({ priceId: 'price_evil' })).toEqual(['price_evil']);

    const allowed = await loadAllowlistedStripePriceIds({
      from(table: string) {
        return {
          select: async () => {
            if (table === 'subscription_tiers') {
              return { data: [{ stripe_price_id: 'price_foundation' }], error: null };
            }
            return { data: [{ stripe_price_id: 'price_addon' }], error: null };
          },
        };
      },
    });
    expect(allowed.has('price_foundation')).toBe(true);
    expect(allowed.has('price_evil')).toBe(false);
  });
});

test.describe('Stripe webhook signature and idempotency', () => {
  test('unsigned events are rejected when APP_ENV is unset, dev, staging, or production', () => {
    const payload = JSON.stringify({ id: 'evt_unsigned', object: 'event', type: 'ping' });
    for (const appEnv of [undefined, 'dev', 'development', 'staging', 'production']) {
      const parsed = parseStripeWebhookEvent(payload, null, unsignedEnv(appEnv));
      expect(parsed.ok, `APP_ENV=${appEnv ?? 'unset'}`).toBe(false);
    }
  });

  test('a bad signature and a stale timestamp are rejected', () => {
    expect(STRIPE_WEBHOOK_TOLERANCE_SECONDS).toBe(300);
    const payload = JSON.stringify({
      id: 'evt_security_sig',
      object: 'event',
      type: 'ping',
      data: { object: {} },
    });
    const env = { STRIPE_WEBHOOK_SECRET: SECRET, NODE_ENV: 'production', APP_ENV: 'production' };
    const forged = parseStripeWebhookEvent(payload, 't=1,v1=deadbeef', env);
    expect(forged.ok).toBe(false);

    const stale = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: SECRET,
      timestamp: Math.floor(Date.now() / 1000) - 600,
    });
    const staleResult = parseStripeWebhookEvent(payload, stale, env);
    expect(staleResult.ok).toBe(false);

    const fresh = Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET });
    const freshResult = parseStripeWebhookEvent(payload, fresh, env);
    expect(freshResult.ok).toBe(true);
  });

  test('a repeated event id is skipped and the bolt-on email is not sent again', async () => {
    let reads = 0;
    const admin = {
      rpc: async (name: string) => {
        if (name === 'claim_stripe_webhook_event') return { data: 'skip', error: null };
        return { error: null };
      },
      from: () => {
        reads += 1;
        throw new Error('duplicate event must not read the database');
      },
    };
    const result = await handleStripeBillingEvent(
      { id: 'evt_security_duplicate', type: 'checkout.session.completed', data: { object: { metadata: {} } } },
      { supabaseAdmin: admin as never },
    );
    expect(result.status).toBe(200);
    expect(result.body.duplicate).toBe(true);
    expect(reads).toBe(0);

    const route = readFileSync(join(root, 'src/app/api/webhooks/stripe/route.ts'), 'utf8');
    expect(route).toContain('duplicate !== true');
    expect(route).toContain("error: 'Internal server error'");
    expect(route).not.toContain('err.message');
  });
});

test.describe('Twilio webhook routes fail closed', () => {
  const previous: Record<string, string | undefined> = {};

  test.beforeEach(() => {
    previous.PLAYWRIGHT_TEST = process.env.PLAYWRIGHT_TEST;
    previous.TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;
    process.env.PLAYWRIGHT_TEST = 'false';
  });

  test.afterEach(() => {
    if (previous.PLAYWRIGHT_TEST === undefined) delete process.env.PLAYWRIGHT_TEST;
    else process.env.PLAYWRIGHT_TEST = previous.PLAYWRIGHT_TEST;
    if (previous.TWILIO_AUTH_TOKEN === undefined) delete process.env.TWILIO_AUTH_TOKEN;
    else process.env.TWILIO_AUTH_TOKEN = previous.TWILIO_AUTH_TOKEN;
  });

  test('SMS and voice reject a missing token and a forged signature', async () => {
    delete process.env.TWILIO_AUTH_TOKEN;
    const smsMissing = await twilioSmsPost(new Request('http://localhost:3001/api/webhooks/twilio/sms', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'From=%2B447700900000&Body=hello',
    }));
    expect(smsMissing.status).toBe(503);

    const voiceMissing = await twilioVoicePost(new Request('http://localhost:3001/api/webhooks/twilio/voice', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'To=%2B447700900111',
    }));
    expect(voiceMissing.status).toBe(503);

    process.env.TWILIO_AUTH_TOKEN = 'twilio-security-test-token';
    const smsForged = await twilioSmsPost(new Request('https://staging.styleflo.ai/api/webhooks/twilio/sms', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': 'forged',
      },
      body: 'From=%2B447700900000&To=%2B447700900111&Body=secret-message',
    }));
    expect(smsForged.status).toBe(403);
    const smsBody = await smsForged.text();
    expect(smsBody).not.toContain('447700900000');
    expect(smsBody).not.toContain('secret-message');

    const voiceForged = await twilioVoicePost(new Request('https://staging.styleflo.ai/api/webhooks/twilio/voice', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': 'forged',
      },
      body: 'To=%2B447700900111&SpeechResult=123456',
    }));
    expect(voiceForged.status).toBe(403);
  });

  test('SMS and voice accept a valid signature', async () => {
    const token = 'twilio-security-test-token';
    process.env.TWILIO_AUTH_TOKEN = token;
    const smsFields = { From: '+447700900000', To: '+447700900111', Body: 'hello' };
    const smsUrl = 'https://staging.styleflo.ai/api/webhooks/twilio/sms';
    const smsSignature = twilio.getExpectedTwilioSignature(token, smsUrl, smsFields);
    const sms = await twilioSmsPost(new Request('http://internal/api/webhooks/twilio/sms', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': smsSignature,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'staging.styleflo.ai',
      },
      body: new URLSearchParams(smsFields).toString(),
    }));
    expect(sms.status).not.toBe(403);
    expect(sms.status).not.toBe(503);

    const voiceFields = { To: '+447700900111', CallSid: 'CA_security' };
    const voiceUrl = 'https://staging.styleflo.ai/api/webhooks/twilio/voice';
    const voiceSignature = twilio.getExpectedTwilioSignature(token, voiceUrl, voiceFields);
    const voice = await twilioVoicePost(new Request('http://internal/api/webhooks/twilio/voice', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': voiceSignature,
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'staging.styleflo.ai',
      },
      body: new URLSearchParams(voiceFields).toString(),
    }));
    expect(voice.status).not.toBe(403);
    expect(voice.status).not.toBe(503);
  });
});
