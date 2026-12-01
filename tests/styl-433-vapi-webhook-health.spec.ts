import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertVapiPhoneImportPayloadSafe,
  buildVapiPhoneImportPayload,
  isImmutableVapiPhoneNumberId,
} from '../src/lib/telephony/provision-safety';
import {
  assessVapiPhoneNumberWebhook,
  auditVapiWebhookConfig,
} from '../src/lib/voice/vapi-webhook-health';
import { isVapiWebhookHealthAuthorized } from '../src/lib/voice/vapi-webhook-health-auth';
import { raiseVapiWebhookUnauthorizedAlert, VAPI_WEBHOOK_UNAUTHORIZED_LOG_PREFIX } from '../src/lib/voice/vapi-webhook-auth-alert';
import { GET as healthGet } from '../src/app/api/voice/vapi-webhook-health/route';
import { POST as vapiPost } from '../src/app/api/webhooks/vapi/route';

const root = process.cwd();

test.describe('STYL-433 Vapi webhook provisioning health', () => {
  test('import payload refuses fixed assistantId and requires X-Vapi-Secret', () => {
    const good = buildVapiPhoneImportPayload({
      phoneNumber: '+441234567890',
      twilioAccountSid: 'ACmock',
      twilioAuthToken: 'tok',
      tenantId: 'tenant-433',
      appUrl: 'https://staging.styleflo.ai',
      webhookSecret: 'hook-secret-433',
    });
    expect(assertVapiPhoneImportPayloadSafe(good).ok).toBe(true);
    const bad = { ...good, assistantId: 'fixed-assistant' };
    expect(assertVapiPhoneImportPayloadSafe(bad).ok).toBe(false);
  });

  test('assessVapiPhoneNumberWebhook flags fixed assistant and bad secret', () => {
    const expected = {
      webhookSecret: 'expected-secret',
      assistantWebhookUrl: 'https://staging.styleflo.ai/api/webhooks/vapi/assistant',
    };
    const issues = assessVapiPhoneNumberWebhook({
      id: 'phone-433',
      number: '+44111',
      assistantId: 'assistant-fixed',
      server: {
        url: 'https://staging.styleflo.ai/api/webhooks/vapi/assistant',
        headers: { 'X-Vapi-Secret': 'wrong-secret' },
      },
    }, expected);
    expect(issues.map((row) => row.code)).toEqual(
      expect.arrayContaining(['fixed_assistant_on_number', 'mismatched_webhook_secret']),
    );
  });

  test('production shared number prefix is immutable', () => {
    expect(isImmutableVapiPhoneNumberId('3829bd68-abcd-ef00-0000-000000000001')).toBe(true);
    expect(isImmutableVapiPhoneNumberId('a1111111-1111-1111-1111-111111111111')).toBe(false);
  });

  test('audit lists issues from mocked Vapi list APIs', async () => {
    const fetchImpl = async (url: string | URL | Request) => {
      if (String(url).includes('/phone-number')) {
        return new Response(JSON.stringify([
          {
            id: 'phone-list-433',
            number: '+441112223344',
            assistantId: 'legacy-assistant',
            server: { url: 'https://staging.styleflo.ai/api/webhooks/vapi/assistant' },
          },
        ]), { status: 200 });
      }
      return new Response('[]', { status: 200 });
    };
    const issues = await auditVapiWebhookConfig({
      env: {
        VAPI_WEBHOOK_SECRET: 'audit-secret',
        APP_ENV: 'staging',
        NODE_ENV: 'test',
        NEXT_PUBLIC_APP_URL: 'https://staging.styleflo.ai',
        VAPI_API_KEY: 'safe-test-vapi-private-key',
      },
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.some((row) => row.code === 'fixed_assistant_on_number')).toBe(true);
  });

  test('webhook 401 raises structured ops alert', async () => {
    const logs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
      original(...args);
    };
    raiseVapiWebhookUnauthorizedAlert({ route: '/api/webhooks/vapi', callId: 'call-401' });
    console.error = original;
    expect(logs.some((line) => line.includes(VAPI_WEBHOOK_UNAUTHORIZED_LOG_PREFIX))).toBe(true);
    const res = await vapiPost(new Request('http://localhost:3001/api/webhooks/vapi', {
      method: 'POST',
      headers: { 'x-vapi-secret': 'wrong-secret' },
      body: JSON.stringify({ message: { type: 'end-of-call-report', call: { id: 'x' } } }),
    }));
    expect(res.status).toBe(401);
  });

  test('health route is authorized like other sweeps', async () => {
    const previous = process.env.VAPI_WEBHOOK_HEALTH_SECRET;
    process.env.VAPI_WEBHOOK_HEALTH_SECRET = 'health-secret-433';
    expect(isVapiWebhookHealthAuthorized('Bearer health-secret-433')).toBe(true);
    const unauthorized = await healthGet(new Request('http://localhost:3001/api/voice/vapi-webhook-health', {
      headers: { authorization: 'Bearer nope' },
    }));
    expect(unauthorized.status).toBe(401);
    const authorized = await healthGet(new Request('http://localhost:3001/api/voice/vapi-webhook-health', {
      headers: { authorization: 'Bearer health-secret-433' },
    }));
    expect([200, 503]).toContain(authorized.status);
    if (previous === undefined) delete process.env.VAPI_WEBHOOK_HEALTH_SECRET;
    else process.env.VAPI_WEBHOOK_HEALTH_SECRET = previous;
  });

  test('provision-safety exposes assertVapiPhoneImportPayloadSafe', () => {
    const src = readFileSync(join(root, 'src/lib/telephony/provision-safety.ts'), 'utf8');
    expect(src).toContain('assertVapiPhoneImportPayloadSafe');
    const flow = readFileSync(join(root, 'src/lib/telephony/provision-flow.ts'), 'utf8');
    expect(flow).toContain('repairProvisionedVapiPhone');
  });
});