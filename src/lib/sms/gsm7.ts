import { gsmSeptetUnits, isGsm7Char } from '@/lib/sms/sms-segments';

const CURLY_SINGLE = /[\u2018\u2019\u201A\u201B]/g;
const CURLY_DOUBLE = /[\u201C\u201D\u201E\u201F]/g;
const DASHES = /[\u2010\u2011\u2012\u2013\u2014\u2015]/g;
const ELLIPSIS = /\u2026/g;
const ODD_SPACES = /[\u00A0\u202F\u2007\u2009\u200A\uFEFF]/g;

/**
 * Map text onto GSM-7. Curly quotes, dashes and ellipsis become plain ASCII.
 * Emoji and other non-GSM characters are dropped. Hyphens and £ are kept.
 */
export function toGsm7(input: string): string {
  const mapped = String(input ?? '')
    .replace(CURLY_SINGLE, "'")
    .replace(CURLY_DOUBLE, '"')
    .replace(DASHES, '-')
    .replace(ELLIPSIS, '...')
    .replace(ODD_SPACES, ' ');

  let out = '';
  for (const char of mapped) {
    if (isGsm7Char(char)) out += char;
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function isGsm7Text(value: string): boolean {
  return gsmSeptetUnits(value) != null;
}
