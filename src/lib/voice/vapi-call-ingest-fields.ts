function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseCost(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

export function resolveVapiEndedReason(message: Record<string, unknown>, call: Record<string, unknown>): string {
  return text(call?.endedReason) || text(message?.endedReason);
}

/** Best-effort Vapi call cost in USD from an end-of-call payload. */
export function resolveVapiCallCostUsd(message: Record<string, unknown>, call: Record<string, unknown>): number | null {
  const bags = [
    message?.cost,
    call?.cost,
    (message?.costBreakdown as Record<string, unknown> | undefined)?.total,
    (call?.costBreakdown as Record<string, unknown> | undefined)?.total,
  ];
  for (const candidate of bags) {
    const parsed = parseCost(candidate);
    if (parsed !== null) return parsed;
  }
  return null;
}

export const PHONE_ASSISTANT_MAX_DURATION_SECONDS = 600;