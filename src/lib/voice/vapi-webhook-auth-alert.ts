export const VAPI_WEBHOOK_UNAUTHORIZED_LOG_PREFIX = '[Vapi Webhook] ALERT unauthorized';

export type VapiWebhookAuthAlertContext = {
  route: string;
  callId?: string | null;
  assistantId?: string | null;
  phoneNumberId?: string | null;
};

/** Structured log when a Vapi webhook is rejected with 401 — ops monitors this prefix. */
export function raiseVapiWebhookUnauthorizedAlert(context: VapiWebhookAuthAlertContext): void {
  console.error(VAPI_WEBHOOK_UNAUTHORIZED_LOG_PREFIX, {
    route: context.route,
    callId: context.callId ?? null,
    assistantId: context.assistantId ?? null,
    phoneNumberId: context.phoneNumberId ?? null,
  });
}