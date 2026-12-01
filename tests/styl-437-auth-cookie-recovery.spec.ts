import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import { createTestNormalUser, type TestUserSession } from './test-auth-helper';

const require = createRequire(__filename);
const { createChunks } = require('@supabase/ssr/dist/main/utils/chunker.js') as {
  createChunks: (key: string, value: string) => Array<{ name: string; value: string }>;
};
const { stringToBase64URL } = require('@supabase/ssr/dist/main/utils/base64url.js') as {
  stringToBase64URL: (value: string) => string;
};

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';

test.describe('STYL-437 login reauth escape hatch', () => {
  let owner: TestUserSession;

  test.beforeAll(async () => {
    owner = await createTestNormalUser();
  });

  test.afterAll(async () => {
    if (owner) await owner.cleanup();
  });

  test('authenticated /login?reauth=1 stays on login instead of redirecting to the dashboard', async ({
    request,
  }) => {
    const anon = createClient(supabaseUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    const { data: login, error } = await anon.auth.signInWithPassword({
      email: owner.user.email,
      password: 'Password123!',
    });
    expect(error).toBeNull();
    expect(login.session?.access_token).toBeTruthy();

    const storageKey = resolveStorageKey(supabaseUrl);
    const cookieHeader = encodeSessionCookies(storageKey, login.session!);

    const response = await request.get('/login?reauth=1', {
      headers: { cookie: cookieHeader },
      maxRedirects: 0,
    });
    expect(response.status()).toBe(200);
    expect(response.url()).toContain('/login');
    const body = await response.text();
    expect(body).toContain('Sign In with Password');
  });
});

function resolveStorageKey(url: string): string {
  const ref = new URL(url).hostname.split('.')[0];
  return `sb-${ref}-auth-token`;
}

function encodeSessionCookies(
  storageKey: string,
  session: { access_token: string; refresh_token: string; expires_at?: number; token_type: string; user: unknown },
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