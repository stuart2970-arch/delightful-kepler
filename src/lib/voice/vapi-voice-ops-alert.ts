export const VAPI_VOICE_OPS_ALERT_PREFIX = '[Vapi Voice] ALERT';

export type VapiVoiceOpsAlertCode =
  | 'custom_llm_unauthorized_ended_reason'
  | 'insufficient_vapi_credits_ended_reason';

export type VapiVoiceOpsAlertContext = {
  callId?: string | null;
  tenantId?: string | null;
  endedReason?: string | null;
};

/** STYL-433: pipeline-error-custom-llm-401* or *-unauthorized ended reasons. */
export function isVapiCustomLlmUnauthorizedEndedReason(endedReason: string): boolean {
  const reason = endedReason.trim();
  if (!reason) return false;
  if (reason.startsWith('pipeline-error-custom-llm-401')) return true;
  if (reason.endsWith('-unauthorized')) return true;
  return false;
}

const INSUFFICIENT_CREDIT_SUBSTRINGS = [
  'insufficient-credit',
  'insufficient-fund',
  'wallet-insufficient',
  'insufficient-wallet',
  'out-of-credit',
  'payment-required',
  'billing-error',
] as const;

/** STYL-431: wallet / insufficient-credits style ended reasons. */
export function isVapiInsufficientCreditsEndedReason(endedReason: string): boolean {
  const lower = endedReason.trim().toLowerCase();
  if (!lower) return false;
  return INSUFFICIENT_CREDIT_SUBSTRINGS.some((fragment) => lower.includes(fragment));
}

export function raiseVapiVoiceOpsAlert(code: VapiVoiceOpsAlertCode, context: VapiVoiceOpsAlertContext): void {
  console.error(VAPI_VOICE_OPS_ALERT_PREFIX, {
    code,
    callId: context.callId ?? null,
    tenantId: context.tenantId ?? null,
    endedReason: context.endedReason ?? null,
  });
}

export function maybeRaiseVapiEndedReasonOpsAlerts(
  endedReason: string,
  context: VapiVoiceOpsAlertContext,
): void {
  if (isVapiCustomLlmUnauthorizedEndedReason(endedReason)) {
    raiseVapiVoiceOpsAlert('custom_llm_unauthorized_ended_reason', context);
  }
  if (isVapiInsufficientCreditsEndedReason(endedReason)) {
    raiseVapiVoiceOpsAlert('insufficient_vapi_credits_ended_reason', context);
  }
}