import crypto from 'node:crypto';

/** Vapi public JWT lifetime for server-side POST /call/web (see docs.vapi.ai/customization/jwt-authentication). */
export const VAPI_PUBLIC_JWT_TTL_SECONDS = 300;

function base64UrlEncode(value: string | Buffer): string {
  const buffer = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return buffer
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export type VapiPublicJwtRestrictions = {
  allowedOrigins: string[];
  allowTransientAssistant: boolean;
};

/**
 * Signs a Vapi **public** JWT with HS256 using the private API key as the secret.
 * Token is used only server-to-server on POST /call/web; never send to the browser.
 */
export function signVapiPublicWebCallJwt(params: {
  orgId: string;
  privateKey: string;
  allowedOrigin: string;
  expiresInSeconds?: number;
}): string {
  const orgId = params.orgId.trim();
  const privateKey = params.privateKey.trim();
  const allowedOrigin = params.allowedOrigin.trim();
  if (!orgId || !privateKey || !allowedOrigin) {
    throw new Error('Vapi public JWT requires orgId, privateKey, and allowedOrigin');
  }

  const now = Math.floor(Date.now() / 1000);
  const exp = now + (params.expiresInSeconds ?? VAPI_PUBLIC_JWT_TTL_SECONDS);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    orgId,
    iat: now,
    exp,
    token: {
      tag: 'public' as const,
      restrictions: {
        allowedOrigins: [allowedOrigin],
        allowTransientAssistant: true,
      },
    },
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signatureInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', privateKey)
    .update(signatureInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${signatureInput}.${signature}`;
}

/** Test helper: decode JWT payload without verifying signature. */
export function decodeVapiJwtPayloadUnsafe(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}