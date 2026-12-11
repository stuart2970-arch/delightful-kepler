/**
 * UK mobile in E.164 (+447 followed by 9 digits). Landlines and short numbers
 * return null so the sweep can skip them.
 */
export function normaliseUkMobile(raw: string | null | undefined): string | null {
  const compact = String(raw ?? '').trim().replace(/[^\d+]/g, '');
  if (!compact) return null;

  let digits = compact;
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  if (digits.startsWith('44') && !digits.startsWith('+')) digits = `+${digits}`;
  if (digits.startsWith('0')) digits = `+44${digits.slice(1)}`;

  if (/^\+447\d{9}$/.test(digits)) return digits;
  return null;
}
