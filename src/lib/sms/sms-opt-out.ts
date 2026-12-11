import { isSmsOptedOut as lookupSmsOptOut } from '@/lib/twilio-sms/opt-out';

/**
 * SMS opt-out port for proactive sends (reminders).
 *
 * `isSmsOptedOut` reads the STYL-462 suppression list. `recordSmsOptOut` here
 * stays a no-op: the sweep calls it with a tenant and a customer number only,
 * and a row also needs the business number. Inbound STOP and Twilio 21610
 * write through `src/lib/twilio-sms/opt-out.ts`.
 */

export type SmsOptOutReason = 'stop' | 'twilio_21610' | 'manual';

export async function isSmsOptedOut(
  tenantId: string,
  phoneE164: string,
): Promise<boolean> {
  return lookupSmsOptOut(tenantId, phoneE164);
}

/**
 * Cannot store a row: this signature has no business number.
 * Inbound STOP and Twilio 21610 write through the opt-out module instead.
 */
export async function recordSmsOptOut(
  _tenantId: string,
  _phoneE164: string,
  _reason: SmsOptOutReason,
): Promise<boolean> {
  return false;
}
