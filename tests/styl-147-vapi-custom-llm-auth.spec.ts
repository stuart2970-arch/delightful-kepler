import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getVapiOrgId } from '../src/lib/env/vapi-config';
import { resolveWebCallAllowedOrigin } from '../src/lib/voice/embed-origin';
import {
  decodeVapiJwtPayloadUnsafe,
  signVapiPublicWebCallJwt,
  VAPI_PUBLIC_JWT_TTL_SECONDS,
} from '../src/lib/voice/vapi-public-jwt';
import {
  applyCustomLlmModelSecretHeader,
  extractVapiWebCallJoin,
  sealWebCallAssistant,
} from '../src/lib/voice/vapi-server';

const root = process.cwd();
const TEST_SECRET = 'styl147-vapi-llm-secret';
const TEST_ORG = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TEST_PRIVATE = 'vapi-test-private-key-for-jwt-signing';

test.describe('STYL-147: Vapi custom-llm X-Vapi-Secret (server only)', () => {
  test('assistant-request builds custom-llm model.headers from VAPI_WEBHOOK_SECRET', () => {
    const src = readFileSync(join(root, 'src/app/api/webhooks/vapi/assistant/route.ts'), 'utf8');
    expect(src).toContain('applyCustomLlmModelSecretHeader');
    expect(src).toContain('VAPI_WEBHOOK_SECRET');
    const model = applyCustomLlmModelSecretHeader(
      { provider: 'custom-llm', url: 'https://app.test/api/voice/bot/', model: 'gemini' },
      TEST_SECRET,
    );
    expect(model.headers).toEqual({ 'X-Vapi-Secret': TEST_SECRET });
  });

  test('sealWebCallAssistant adds model.headers and keeps server webhook headers', () => {
    const sealed = sealWebCallAssistant(
      {
        model: {
          provider: 'custom-llm',
          url: 'https://app.test/api/voice/bot/',
          model: 'gemini',
        },
      },
      { url: 'https://app.test/api/webhooks/vapi', secret: TEST_SECRET },
    );
    const model = sealed.model as { headers?: Record<string, string> };
    expect(model.headers?.['X-Vapi-Secret']).toBe(TEST_SECRET);
    const server = sealed.server as { headers?: Record<string, string> };
    expect(server.headers?.['X-Vapi-Secret']).toBe(TEST_SECRET);
  });

  test('signVapiPublicWebCallJwt matches Vapi public JWT shape', () => {
    const origin = 'https://salon.example';
    const jwt = signVapiPublicWebCallJwt({
      orgId: TEST_ORG,
      privateKey: TEST_PRIVATE,
      allowedOrigin: origin,
      expiresInSeconds: VAPI_PUBLIC_JWT_TTL_SECONDS,
    });
    expect(jwt.split('.')).toHaveLength(3);
    const payload = decodeVapiJwtPayloadUnsafe(jwt);
    expect(payload?.orgId).toBe(TEST_ORG);
    const token = payload?.token as Record<string, unknown>;
    expect(token?.tag).toBe('public');
    const restrictions = token?.restrictions as Record<string, unknown>;
    expect(restrictions?.allowedOrigins).toEqual([origin]);
    expect(restrictions?.allowTransientAssistant).toBe(true);
    const now = Math.floor(Date.now() / 1000);
    expect(Number(payload?.exp)).toBeGreaterThan(now);
    expect(Number(payload?.exp)).toBeLessThanOrEqual(now + VAPI_PUBLIC_JWT_TTL_SECONDS + 2);
  });

  test('web-call route uses POST /call/web with signed public JWT and Origin header', () => {
    const src = readFileSync(join(root, 'src/app/api/voice/web-call/route.ts'), 'utf8');
    expect(src).toContain('https://api.vapi.ai/call/web');
    expect(src).not.toMatch(/api\.vapi\.ai\/call'/);
    expect(src).toContain('signVapiPublicWebCallJwt');
    expect(src).toContain('getVapiOrgId');
    expect(src).toContain('Origin: allowedOrigin');
    expect(src).not.toMatch(/NextResponse\.json\([^)]*jwt/i);
    expect(src).not.toMatch(/console\.(log|debug|info)\([^)]*vapiBearerJwt/i);
    expect(src).not.toMatch(/console\.(log|debug|info)\([^)]*privateKey/i);
  });

  test('resolveWebCallAllowedOrigin prefers the embed request origin', () => {
    const req = new Request('https://app.test/api/voice/web-call', {
      method: 'POST',
      headers: { Origin: 'https://embed.client' },
    });
    expect(resolveWebCallAllowedOrigin(req, 'https://staging.styleflo.ai')).toBe('https://embed.client');
    const noOrigin = new Request('https://app.test/api/voice/web-call', { method: 'POST' });
    expect(resolveWebCallAllowedOrigin(noOrigin, 'https://staging.styleflo.ai')).toBe('https://staging.styleflo.ai');
  });

  test('extractVapiWebCallJoin reads webCallUrl or transport.callUrl', () => {
    expect(extractVapiWebCallJoin({ id: 'c1', webCallUrl: 'https://daily.test/room-a' })).toEqual({
      id: 'c1',
      webCallUrl: 'https://daily.test/room-a',
    });
    expect(
      extractVapiWebCallJoin({ id: 'c2', transport: { provider: 'daily', callUrl: 'https://daily.test/room-b' } }),
    ).toEqual({
      id: 'c2',
      webCallUrl: 'https://daily.test/room-b',
    });
    expect(extractVapiWebCallJoin({ id: 'c3' })).toBeNull();
  });

  test('getVapiOrgId reads VAPI_ORG_ID', () => {
    expect(getVapiOrgId({ VAPI_ORG_ID: 'org-uuid' } as NodeJS.ProcessEnv)).toBe('org-uuid');
    expect(getVapiOrgId({ VAPI_ORG_ID: '  ' } as NodeJS.ProcessEnv)).toBe('');
  });

  test('web-call route returns only join metadata to the browser, not the sealed assistant', () => {
    const src = readFileSync(join(root, 'src/app/api/voice/web-call/route.ts'), 'utf8');
    expect(src).toContain('sealWebCallAssistant');
    expect(src).toMatch(/NextResponse\.json\(\{\s*id:\s*join\.id,\s*webCallUrl:\s*join\.webCallUrl/);
    expect(src).not.toMatch(/NextResponse\.json\(\s*assistant/);
    for (const rel of ['src/widget/index.ts', 'src/widget/embed.ts']) {
      const widget = readFileSync(join(root, rel), 'utf8');
      expect(widget).not.toContain('VAPI_WEBHOOK_SECRET');
      expect(widget).not.toContain('X-Vapi-Secret');
      expect(widget).not.toContain('VAPI_ORG_ID');
    }
  });
});