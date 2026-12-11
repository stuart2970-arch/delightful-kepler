/**
 * SMS opt-out port for proactive sends (reminders).
 *
 * STYL-462 owns the per-business suppression list and will replace these two
 * functions (same names and arguments). Until that lands, nobody is treated as
 * opted out and a Twilio 21610 does not write a suppression row. Callers keep
 * working either way: a real implementation returns true from `isSmsOptedOut`
 * and `recordSmsOptOut` once it has stored the number.
 */

export type SmsOptOutReason = 'stop' | 'twilio_21610' | 'manual';

export async function isSmsOptedOut(
  _tenantId: string,
  _phoneE164: string,
): Promise<boolean> {
  return false;
}

/**
 * Records a suppression. The stub returns false and writes nothing.
 * STYL-462 should return true after the row is stored.
 */
export async function recordSmsOptOut(
  _tenantId: string,
  _phoneE164: string,
  _reason: SmsOptOutReason,
): Promise<boolean> {
  return false;
}
