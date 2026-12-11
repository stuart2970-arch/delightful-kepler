import {
  createSmsServiceClient,
  isSmsOptedOut as lookupSmsOptOut,
  recordSmsOptOut as writeSmsOptOut,
} from '@/lib/twilio-sms/opt-out';

/**
 * SMS opt-out port for proactive sends (reminders and delivery callbacks).
 *
 * `isSmsOptedOut` reads the STYL-462 suppression list. `recordSmsOptOut` stores
 * a 21610 from the status callback, using the tenant's StyleFlo number as the
 * business number. Inbound STOP still writes through `src/lib/twilio-sms/opt-out.ts`.
 */

export type SmsOptOutReason = 'stop' | 'twilio_21610' | 'manual';

export async function isSmsOptedOut(
  tenantId: string,
  phoneE164: string,
): Promise<boolean> {
  return lookupSmsOptOut(tenantId, phoneE164);
}

/**
 * Stores a suppression for a delivery-status 21610.
 * Returns false when the tenant has no StyleFlo number or the write fails.
 */
export async function recordSmsOptOut(
  tenantId: string,
  phoneE164: string,
  reason: SmsOptOutReason,
): Promise<boolean> {
  try {
    const supabase = createSmsServiceClient();
    const { data, error } = await supabase
      .from('tenants')
      .select('twilio_mobile_number')
      .eq('id', tenantId)
      .maybeSingle();
    const businessNumber = data?.twilio_mobile_number;
    if (error || !businessNumber) return false;
    await writeSmsOptOut(supabase, {
      tenantId,
      businessNumber,
      customerPhone: phoneE164,
      reason,
    });
    return true;
  } catch {
    console.error('[SMS opt-out] Could not store suppression from a delivery callback');
    return false;
  }
}
