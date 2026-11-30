import { timingSafeEqual } from 'node:crypto';

export const VAPI_CALL_DELETE_SWEEP_SECRET_ENV = 'VAPI_CALL_DELETE_SWEEP_SECRET';

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function bearerToken(authorization: string | null): string {
  const raw = (authorization || '').trim();
  if (!/^Bearer\s+/i.test(raw)) return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

/** Fail closed. An unset, blank, or mismatched secret never runs the sweep. */
export function isVapiCallDeleteSweepAuthorized(
  authorization: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected = (env[VAPI_CALL_DELETE_SWEEP_SECRET_ENV] || '').trim();
  if (!expected) return false;
  const token = bearerToken(authorization);
  if (!token) return false;
  return safeEqual(token, expected);
}