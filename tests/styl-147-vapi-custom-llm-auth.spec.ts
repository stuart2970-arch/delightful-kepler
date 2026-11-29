import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyCustomLlmModelSecretHeader, sealWebCallAssistant } from '../src/lib/voice/vapi-server';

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

  test('web-call route returns only join metadata to the browser, not the sealed assistant', () => {
    const src = readFileSync(join(root, 'src/app/api/voice/web-call/route.ts'), 'utf8');
    expect(src).toContain('sealWebCallAssistant');
    expect(src).toMatch(/NextResponse\.json\(\{\s*id,\s*webCallUrl/);
    expect(src).not.toMatch(/NextResponse\.json\(\s*assistant/);
    for (const rel of ['src/widget/index.ts', 'src/widget/embed.ts']) {
      const widget = readFileSync(join(root, rel), 'utf8');
      expect(widget).not.toContain('VAPI_WEBHOOK_SECRET');
      expect(widget).not.toContain('X-Vapi-Secret');
    }
  });
});