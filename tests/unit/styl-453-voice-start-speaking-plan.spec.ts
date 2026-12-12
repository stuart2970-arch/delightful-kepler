import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VAPI_VOICE_START_SPEAKING_PLAN } from '@/lib/voice/start-speaking-plan';
import { buildWebCallVapiStartFields } from '@/lib/voice/web-call-config';

test.describe('STYL-453 voice endpointing configuration', () => {
  test('shared startSpeakingPlan waits longer on number dictation pauses', () => {
    expect(VAPI_VOICE_START_SPEAKING_PLAN.transcriberEndpointingPlan.onNumberSeconds).toBeGreaterThanOrEqual(1);
    expect(VAPI_VOICE_START_SPEAKING_PLAN.waitSeconds).toBeGreaterThanOrEqual(0.6);
  });

  test('web call widget payload and server seal include startSpeakingPlan', () => {
    const fields = buildWebCallVapiStartFields();
    expect(fields.startSpeakingPlan).toEqual(VAPI_VOICE_START_SPEAKING_PLAN);
    const sealSrc = readFileSync(join(process.cwd(), 'src/lib/voice/vapi-server.ts'), 'utf8');
    expect(sealSrc).toContain('VAPI_VOICE_START_SPEAKING_PLAN');
    const assistantRoute = readFileSync(
      join(process.cwd(), 'src/app/api/webhooks/vapi/assistant/route.ts'),
      'utf8',
    );
    expect(assistantRoute).toContain('VAPI_VOICE_START_SPEAKING_PLAN');
  });
});