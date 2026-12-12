export type SmsReminderEligibility =
  | { eligible: true }
  | { eligible: false; reason: string };

/**
 * Reminders require a provisioned StyleFlo mobile number on the tenant.
 * The mobile bolt-on and calendar connection are enforced when sending (STYL-466).
 */
export function smsReminderEligibilityForTenant(tenant: {
  twilio_mobile_number?: string | null;
}): SmsReminderEligibility {
  const mobile = (tenant.twilio_mobile_number || '').trim();
  if (!mobile) {
    return {
      eligible: false,
      reason: 'Add a StyleFlo mobile number before turning on SMS appointment reminders.',
    };
  }
  return { eligible: true };
}

export function parseSmsReminderTiming(value: unknown): '24h' | 'morning_of' | null {
  if (value === '24h' || value === 'morning_of') return value;
  return null;
}