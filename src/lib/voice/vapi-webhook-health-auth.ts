import { timingSafeEqual } from 'node:crypto';

export const VAPI_WEBHOOK_HEALTH_SECRET_ENV = 'VAPI_WEBHOOK_HEALTH_SECRET';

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

export function isVapiWebhookHealthAuthorized(
  authorization: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected = (env[VAPI_WEBHOOK_HEALTH_SECRET_ENV] || '').trim();
  if (!expected) return false;
  const token = bearerToken(authorization);
  if (!token) return false;
  return safeEqual(token, expected);
}