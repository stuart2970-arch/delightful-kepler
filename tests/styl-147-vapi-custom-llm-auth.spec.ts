import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyCustomLlmModelSecretHeader,
  buildVapiPrivateWebCallPayload,
  extractVapiWebCallJoin,
  sealWebCallAssistant,
  VAPI_DAILY_WEB_CALL_TRANSPORT,
} from '../src/lib/voice/vapi-server';

const root = process.cwd();
const TEST_SECRET = 'styl147-vapi-llm-secret';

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

  test('private-key web call uses POST /call with daily transport, not /call/web', () => {
    const src = readFileSync(join(root, 'src/app/api/voice/web-call/route.ts'), 'utf8');
    expect(src).toContain('https://api.vapi.ai/call');
    expect(src).not.toContain('call/web');
    expect(src).toContain('buildVapiPrivateWebCallPayload');
    const payload = buildVapiPrivateWebCallPayload({
      model: { provider: 'custom-llm', url: 'https://app.test/api/voice/bot/' },
    });
    expect(payload.transport).toEqual(VAPI_DAILY_WEB_CALL_TRANSPORT);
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

  test('web-call route returns only join metadata to the browser, not the sealed assistant', () => {
    const src = readFileSync(join(root, 'src/app/api/voice/web-call/route.ts'), 'utf8');
    expect(src).toContain('sealWebCallAssistant');
    expect(src).toMatch(/NextResponse\.json\(\{\s*id:\s*join\.id,\s*webCallUrl:\s*join\.webCallUrl/);
    expect(src).not.toMatch(/NextResponse\.json\(\s*assistant/);
    for (const rel of ['src/widget/index.ts', 'src/widget/embed.ts']) {
      const widget = readFileSync(join(root, rel), 'utf8');
      expect(widget).not.toContain('VAPI_WEBHOOK_SECRET');
      expect(widget).not.toContain('X-Vapi-Secret');
    }
  });
});