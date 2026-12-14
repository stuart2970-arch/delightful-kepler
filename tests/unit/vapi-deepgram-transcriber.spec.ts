import { test, expect } from '@playwright/test';
import {
  buildDeepgramTranscriber,
  VAPI_DEEPGRAM_TRANSCRIBER_PROPERTY_KEYS,
} from '@/lib/voice/deepgram-transcriber';

test.describe('Vapi Deepgram transcriber payload', () => {
  test('uses keyterm (not keyterms) when staff names are provided', () => {
    const payload = buildDeepgramTranscriber(['David', 'Jane']);
    expect(payload).toHaveProperty('keyterm', ['David', 'Jane']);
    expect(payload).not.toHaveProperty('keyterms');
  });

  test('omits keyterm when no staff names qualify', () => {
    const payload = buildDeepgramTranscriber(['', 'a']);
    expect(payload).not.toHaveProperty('keyterm');
    expect(payload).not.toHaveProperty('keyterms');
  });

  test('sends only known DeepgramTranscriber property keys to Vapi', () => {
    const payload = buildDeepgramTranscriber(['Stuart', 'Sarah']);
    const allowed = new Set<string>(VAPI_DEEPGRAM_TRANSCRIBER_PROPERTY_KEYS);
    for (const key of Object.keys(payload)) {
      expect(allowed.has(key), `unexpected transcriber key: ${key}`).toBe(true);
    }
    expect(payload).toMatchObject({
      provider: 'deepgram',
      model: 'nova-3',
      language: 'en-GB',
      endpointing: 400,
    });
  });
});