/**
 * Playwright-only helpers for encoding Supabase SSR auth cookies in e2e tests.
 * Not imported by production routes.
 */
import { createRequire } from 'node:module';

const requireForCookies = createRequire(__filename);
const { createChunks } = requireForCookies('@supabase/ssr/dist/main/utils/chunker.js') as {
  createChunks: (key: string, value: string) => Array<{ name: string; value: string }>;
};
const { stringToBase64URL } = requireForCookies('@supabase/ssr/dist/main/utils/base64url.js') as {
  stringToBase64URL: (value: string) => string;
};

export function resolveSupabaseAuthStorageKey(url: string): string {
  const ref = new URL(url).hostname.split('.')[0];
  return `sb-${ref}-auth-token`;
}

export function encodeSupabaseSessionCookies(
  storageKey: string,
  session: {
    access_token: string;
    refresh_token: string;
    expires_at?: number;
    token_type: string;
    user: unknown;
  },
): string {
  const stored = {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_in: 3600,
    expires_at: session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
    token_type: session.token_type,
    user: session.user,
  };
  const encoded = `base64-${stringToBase64URL(JSON.stringify(stored))}`;
  const chunks = createChunks(storageKey, encoded);
  return chunks.map((chunk) => `${chunk.name}=${chunk.value}`).join('; ');
}