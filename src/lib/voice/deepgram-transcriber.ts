const DEFAULT_UK_VOICE_ID = 'c8MZcZcr0JnMAwkwnTIu';

export const DEFAULT_VOICE_FALLBACK_ID = DEFAULT_UK_VOICE_ID;

export type DeepgramTranscriberConfig = {
  provider: 'deepgram';
  model: 'nova-3';
  language: 'en-GB';
  endpointing: number;
  keyterms?: string[];
};

export function buildDeepgramTranscriber(staffNames: string[] = []): DeepgramTranscriberConfig {
  const keyterms = staffNames
    .map((name) => name.trim())
    .filter((name) => name.length >= 2);

  return {
    provider: 'deepgram',
    model: 'nova-3',
    language: 'en-GB',
    endpointing: 150,
    ...(keyterms.length > 0 ? { keyterms } : {}),
  };
}