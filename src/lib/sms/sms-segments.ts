const GSM_7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ \x1BÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';

const GSM_7_EXTENDED = '^{}\\[~]|€';

const GSM_BASIC_SET = new Set([...GSM_7_BASIC, ...GSM_7_EXTENDED]);

export function isGsm7Char(char: string): boolean {
  return GSM_BASIC_SET.has(char);
}

/** Septet length for a GSM-7 string, or null when any character is outside GSM-7. */
export function gsmSeptetUnits(body: string): number | null {
  let units = 0;
  for (const char of String(body ?? '')) {
    if (!GSM_BASIC_SET.has(char)) return null;
    units += GSM_7_EXTENDED.includes(char) ? 2 : 1;
  }
  return units;
}

/**
 * Twilio-style segment count: GSM-7 (160/153) or UCS-2 (70/67) when non-GSM characters appear.
 */
export function countSmsSegments(body: string): number {
  const text = String(body ?? '');
  if (text.length === 0) return 0;

  let isGsm = true;
  let units = 0;
  for (const char of text) {
    if (GSM_BASIC_SET.has(char)) {
      units += GSM_7_EXTENDED.includes(char) ? 2 : 1;
    } else {
      isGsm = false;
      break;
    }
  }

  if (isGsm) {
    if (units <= 160) return 1;
    return Math.ceil(units / 153);
  }

  const ucsLen = [...text].length;
  if (ucsLen <= 70) return 1;
  return Math.ceil(ucsLen / 67);
}