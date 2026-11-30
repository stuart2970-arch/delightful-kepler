/**
 * Vapi end-of-call voice minute billing (STYL-311).
 * Any partial minute rounds up (Math.ceil) per call when the call is billable.
 */

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Non-billable Vapi `endedReason` patterns (suffix `*` = prefix match). */
export const NON_BILLABLE_VAPI_ENDED_REASON_PATTERNS = [
  'call.start.error*',
  'pipeline-error*',
  'call.in-progress.error*',
  'assistant-request-*',
  'assistant-not-*',
  'customer-did-not-answer',
  'customer-busy',
  'twilio-failed-to-connect-call',
  'vonage-failed-to-connect-call',
] as const;

export function isNonBillableVapiEndedReason(endedReason: string): boolean {
  const reason = text(endedReason);
  if (!reason) return false;
  for (const pattern of NON_BILLABLE_VAPI_ENDED_REASON_PATTERNS) {
    if (pattern.endsWith('*')) {
      const prefix = pattern.slice(0, -1);
      if (reason.startsWith(prefix)) return true;
    } else if (reason === pattern) {
      return true;
    }
  }
  return false;
}

function resolveEndedReason(message: Record<string, unknown>, call: Record<string, unknown>): string {
  return text(call?.endedReason) || text(message?.endedReason);
}

function durationFromFallbackFields(message: Record<string, unknown>, call: Record<string, unknown>): number {
  const seconds = [message?.durationSeconds, call?.durationSeconds, message?.duration, call?.duration].find(
    (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
  );
  if (typeof seconds === 'number') return Math.ceil(seconds / 60);

  const ms = [message?.durationMs, call?.durationMs].find(
    (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
  );
  if (typeof ms === 'number') return Math.ceil(ms / 60000);

  return 0;
}

/**
 * Billable voice minutes for a Vapi end-of-call payload (0 = do not write usage_ledger consumption).
 */
export function voiceCallBillableMinutes(message: Record<string, unknown>, call: Record<string, unknown>): number {
  const endedReason = resolveEndedReason(message, call);
  if (endedReason && isNonBillableVapiEndedReason(endedReason)) {
    return 0;
  }

  const started = text(message?.startedAt) || text(call?.startedAt);
  const ended = text(message?.endedAt) || text(call?.endedAt);

  if (started && ended) {
    const ms = Date.parse(ended) - Date.parse(started);
    if (Number.isFinite(ms)) {
      if (ms > 0) return Math.ceil(ms / 60000);
      return 0;
    }
  }

  return durationFromFallbackFields(message, call);
}