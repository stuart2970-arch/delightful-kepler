/**
 * Helpers for WhatsApp Cloud API onboarding (STYL-258).
 */

const PIN_PATTERN = /^\d{6}$/;

export function generateWhatsAppRegistrationPin(): string {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

/**
 * Reuses the stored registration PIN on retry when it decrypts to a valid 6-digit value.
 */
export function resolveWhatsAppRegistrationPin(
  existingPinEnc: string | null | undefined,
  decryptPin: (encryptedPin: string) => string,
): string {
  if (!existingPinEnc) {
    return generateWhatsAppRegistrationPin();
  }

  try {
    const reused = decryptPin(existingPinEnc).trim();
    if (PIN_PATTERN.test(reused)) {
      return reused;
    }
  } catch {
    // fall through to a fresh PIN
  }

  return generateWhatsAppRegistrationPin();
}

export function canMarkWhatsAppConnected(
  subscribeResult: { success: boolean },
  registerResult: { success: boolean },
): boolean {
  return subscribeResult.success && registerResult.success;
}