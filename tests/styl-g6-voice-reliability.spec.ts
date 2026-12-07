import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import {
  isVapiCustomLlmUnauthorizedEndedReason,
  isVapiInsufficientCreditsEndedReason,
  raiseVapiVoiceOpsAlert,
  VAPI_VOICE_OPS_ALERT_PREFIX,
} from '../src/lib/voice/vapi-voice-ops-alert';
import { PHONE_ASSISTANT_MAX_DURATION_SECONDS } from '../src/lib/voice/vapi-call-ingest-fields';

const root = process.cwd();
const CHATBOT_ID = 'e0000000-0000-0000-0000-000000000002';
const vapiSecret = process.env.VAPI_WEBHOOK_SECRET || 'test-vapi-webhook-secret';
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

test.describe('G6: voice reliability and monitoring (STYL-340, 344, 431, 433)', () => {
  test.beforeEach(async () => {
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await admin.from('chat_rate_limits').delete().like('rate_key', 'rate:voice-llm:%');
  });

  test('STYL-340: legacy voice completion route enforces per-bot rate limit', async ({ request }) => {
    const headers = {
      'x-vapi-secret': vapiSecret,
      'x-test-voice-completion-rate-limit-ip': '500',
      'x-test-voice-completion-rate-limit-bot': '1',
      'x-forwarded-for': `g6-rate-bot-${Date.now()}`,
    };
    const payload = {
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
    };
    const path = `/api/voice/chat/completions?chatbotId=${CHATBOT_ID}`;
    const first = await request.post(path, { headers, data: payload });
    expect(first.status()).toBe(200);
    const second = await request.post(path, { headers, data: payload });
    expect(second.status()).toBe(429);
  });

  test('STYL-340: per-IP rate limit returns 429 on voice completion route', async ({ request }) => {
    const headers = {
      'x-vapi-secret': vapiSecret,
      'x-test-voice-completion-rate-limit-ip': '1',
      'x-test-voice-completion-rate-limit-bot': '500',
      'x-forwarded-for': `g6-rate-ip-${Date.now()}`,
    };
    const payload = {
      messages: [{ role: 'user', content: 'hello' }],
      stream: false,
    };
    const path = `/api/voice/${CHATBOT_ID}/chat/completions`;
    const first = await request.post(path, { headers, data: payload });
    expect(first.status()).toBe(200);
    const second = await request.post(path, { headers, data: payload });
    expect(second.status()).toBe(429);
  });

  test('STYL-344: phone assistant webhook sets maxDurationSeconds to match widget', () => {
    const src = readFileSync(join(root, 'src/app/api/webhooks/vapi/assistant/route.ts'), 'utf8');
    expect(src).toContain('maxDurationSeconds');
    expect(src).toContain('PHONE_ASSISTANT_MAX_DURATION_SECONDS');
    expect(PHONE_ASSISTANT_MAX_DURATION_SECONDS).toBe(600);
  });

  test('STYL-431: connected accounts marks null Vapi balance as unavailable', () => {
    const src = readFileSync(join(root, 'src/app/api/superadmin/connected-accounts/route.ts'), 'utf8');
    expect(src).toContain('creditBalanceUnavailable');
    expect(src).toContain('monthToDateSpendUsd');
    expect(src).toContain('concurrencyAssumed');
    const ui = readFileSync(join(root, 'src/components/superadmin/ConnectedAccountsView.tsx'), 'utf8');
    expect(ui).toContain('Balance not available');
    expect(ui).not.toContain('Pay-As-You-Go');
  });

  test('STYL-433: custom LLM 401 ended reasons raise ops alert', () => {
    expect(isVapiCustomLlmUnauthorizedEndedReason('pipeline-error-custom-llm-401-unauthorized')).toBe(true);
    expect(isVapiCustomLlmUnauthorizedEndedReason('pipeline-error-custom-llm-401')).toBe(true);
    expect(isVapiCustomLlmUnauthorizedEndedReason('vendor-hook-unauthorized')).toBe(true);
    expect(isVapiCustomLlmUnauthorizedEndedReason('customer-ended-call')).toBe(false);

    const logs: string[] = [];
    const prev = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
      prev(...args);
    };
    raiseVapiVoiceOpsAlert('custom_llm_unauthorized_ended_reason', {
      callId: 'call-g6',
      endedReason: 'pipeline-error-custom-llm-401-unauthorized',
    });
    console.error = prev;
    expect(logs.some((line) => line.includes(VAPI_VOICE_OPS_ALERT_PREFIX))).toBe(true);
  });

  test('STYL-431: insufficient-credits ended reasons raise ops alert', () => {
    expect(isVapiInsufficientCreditsEndedReason('call.start.error-insufficient-credits')).toBe(true);
    expect(isVapiInsufficientCreditsEndedReason('pipeline-error-wallet-insufficient')).toBe(true);
    expect(isVapiInsufficientCreditsEndedReason('customer-ended-call')).toBe(false);
  });

  test('STYL-433: release checklist documents landline phone-call smoke test', () => {
    const doc = readFileSync(join(root, 'docs/release-checklist.md'), 'utf8');
    expect(doc.toLowerCase()).toContain('landline phone-call smoke test');
    expect(doc).toContain('3829bd68');
    expect(doc).toContain('endedReason');
  });

  test('end-of-call ingest stores ended reason telemetry helper on webhook path', () => {
    const src = readFileSync(join(root, 'src/lib/voice/end-of-call-report.ts'), 'utf8');
    expect(src).toContain('maybeRaiseVapiEndedReasonOpsAlerts');
    expect(src).toContain('ended_reason');
    expect(src).toContain('cost_usd');
  });
});