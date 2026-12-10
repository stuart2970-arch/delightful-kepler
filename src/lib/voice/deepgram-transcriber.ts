const DEFAULT_UK_VOICE_ID = 'c8MZcZcr0JnMAwkwnTIu';

export const DEFAULT_VOICE_FALLBACK_ID = DEFAULT_UK_VOICE_ID;

/** Subset of Vapi `DeepgramTranscriber` we send on assistant/web-call payloads. */
export const VAPI_DEEPGRAM_TRANSCRIBER_PROPERTY_KEYS = [
  'provider',
  'model',
  'language',
  'endpointing',
  'keyterm',
] as const;

export type DeepgramTranscriberConfig = {
  provider: 'deepgram';
  model: 'nova-3';
  language: 'en-GB';
  endpointing: number;
  /** Vapi OpenAPI field name is `keyterm`, not `keyterms`. */
  keyterm?: string[];
};

export function buildDeepgramTranscriber(staffNames: string[] = []): DeepgramTranscriberConfig {
  const keyterm = staffNames
    .map((name) => name.trim())
    .filter((name) => name.length >= 2);

  return {
    provider: 'deepgram',
    model: 'nova-3',
    language: 'en-GB',
    endpointing: 400,
    ...(keyterm.length > 0 ? { keyterm } : {}),
  };
}