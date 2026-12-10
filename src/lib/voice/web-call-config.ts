import { VAPI_NO_RECORDING_ASSISTANT_FLAGS } from '@/lib/voice/vapi-recording-policy';
import { VAPI_VOICE_START_SPEAKING_PLAN } from '@/lib/voice/start-speaking-plan';

/**
 * Browser-safe fields for a web call. The widget posts these to
 * `/api/voice/web-call`, which creates the Vapi call with the webhook
 * header attached. Do not put `server.url`, `server.secret`, or
 * `server.headers` in the browser payload.
 */
export function buildWebCallVapiStartFields(_webhookHost?: string): typeof VAPI_NO_RECORDING_ASSISTANT_FLAGS & {
  startSpeakingPlan: typeof VAPI_VOICE_START_SPEAKING_PLAN;
} {
  return {
    recordingEnabled: false,
    artifactPlan: {
      recordingEnabled: false,
      videoRecordingEnabled: false,
    },
    startSpeakingPlan: VAPI_VOICE_START_SPEAKING_PLAN,
  };
}
