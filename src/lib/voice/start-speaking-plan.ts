/** Vapi assistant `startSpeakingPlan` tuned for UK voice booking (STYL-453). */
export const VAPI_VOICE_START_SPEAKING_PLAN = {
  waitSeconds: 0.7,
  smartEndpointingEnabled: true,
  transcriptionEndpointingPlan: {
    onPunctuationSeconds: 0.2,
    onNoPunctuationSeconds: 0.65,
    onNumberSeconds: 1.2,
  },
} as const