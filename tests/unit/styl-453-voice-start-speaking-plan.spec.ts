import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VAPI_VOICE_START_SPEAKING_PLAN } from '@/lib/voice/start-speaking-plan';
import { buildWebCallVapiStartFields } from '@/lib/voice/web-call-config';

/** Keys Vapi accepts on `StartSpeakingPlan` (see docs.vapi.ai Create Assistant). */
const VAPI_START_SPEAKING_PLAN_KEYS = new Set([
  'waitSeconds',
  'smartEndpointingPlan',
  'customEndpointingRules',
  'transcriptionEndpointingPlan',
  'smartEndpointingEnabled',
]);

test.describe('STYL-453 voice endpointing configuration', () => {
  test('startSpeakingPlan uses Vapi field names only (transcriptionEndpointingPlan, not transcriberEndpointingPlan)', () => {
    const plan = VAPI_VOICE_START_SPEAKING_PLAN as Record<string, unknown>;
    expect(plan).toHaveProperty('transcriptionEndpointingPlan');
    expect(plan).not.toHaveProperty('transcriberEndpointingPlan');
    for (const key of Object.keys(plan)) {
      expect(VAPI_START_SPEAKING_PLAN_KEYS.has(key), `unexpected startSpeakingPlan key: ${key}`).toBe(true);
    }
    const endpointing = plan.transcriptionEndpointingPlan as Record<string, number>;
    expect(endpointing.onPunctuationSeconds).toBe(0.2);
    expect(endpointing.onNoPunctuationSeconds).toBe(0.65);
    expect(endpointing.onNumberSeconds).toBe(1.2);
    const serialized = JSON.stringify(buildWebCallVapiStartFields().startSpeakingPlan);
    expect(serialized).toContain('transcriptionEndpointingPlan');
    expect(serialized).not.toContain('transcriberEndpointingPlan');
  });

  test('shared startSpeakingPlan waits longer on number dictation pauses', () => {
    expect(VAPI_VOICE_START_SPEAKING_PLAN.transcriptionEndpointingPlan.onNumberSeconds).toBeGreaterThanOrEqual(1);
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