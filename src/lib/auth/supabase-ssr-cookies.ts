import {
  clearAuthCookiesAtScopes,
  type CookieOptions,
  type CookieOptionsWithName,
} from '@supabase/ssr';
import { parse, serialize } from 'cookie';
import type { NextRequest, NextResponse } from 'next/server';
import { resolveSsoCookieDomain, type CookieDomainInput } from '@/lib/env/cookie-domain';
import { resetSupabaseBrowserClient } from '@/lib/supabase-browser';

export const RECENT_SIGN_IN_STORAGE_KEY = 'styleflo:recent-sign-in';
export const RECENT_SIGN_IN_WINDOW_MS = 120_000;
export const LOGIN_REAUTH_QUERY = 'reauth';

export function resolveSupabaseAuthStorageKey(supabaseUrl: string): string {
  try {
    const ref = new URL(supabaseUrl).hostname.split('.')[0];
    return `sb-${ref}-auth-token`;
  } catch {
    return 'sb-auth-token';
  }
}

function cookieDomainInput(hostname?: string): CookieDomainInput & { hostname?: string } {
  return {
    appEnv: process.env.APP_ENV || process.env.NEXT_PUBLIC_ENV,
    nodeEnv: process.env.NODE_ENV,
    hostname,
  };
}

/** Cookie scopes that may each hold a duplicate sb-*-auth-token (host-only vs parent domain). */
export function listAuthCookieClearScopes(hostname?: string): Array<Partial<CookieOptions>> {
  const input = cookieDomainInput(hostname);
  const primary = resolveSsoCookieDomain(input);
  const scopes: Array<Partial<CookieOptions>> = [{ path: '/' }];
  if (primary) {
    scopes.push({ path: '/', domain: primary });
  }
  const extras = ['.styleflo.ai', '.styleflo.test'];
  for (const domain of extras) {
    if (domain !== primary) {
      scopes.push({ path: '/', domain });
    }
  }
  return scopes;
}

export function resolveSupabaseAuthCookieOptions(hostname?: string): CookieOptionsWithName {
  const host = (hostname || '').split(':')[0].toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1';
  const domain = isLocalHost ? undefined : resolveSsoCookieDomain(cookieDomainInput(hostname));
  const isDev =
    process.env.NODE_ENV === 'development' ||
    process.env.NODE_ENV === 'test' ||
    (process.env.APP_ENV || process.env.NEXT_PUBLIC_ENV || '').trim().toLowerCase() === 'development';

  return {
    path: '/',
    sameSite: 'lax',
    secure: !(isLocalHost || isDev),
    ...(domain ? { domain } : {}),
  };
}

export function isRefreshTokenNotFoundError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') {
    return /refresh_token_not_found/i.test(error);
  }
  if (typeof error === 'object') {
    const record = error as { code?: string; message?: string; error?: string; error_code?: string };
    const code = record.code || record.error_code || '';
    const message = record.message || record.error || '';
    return (
      code === 'refresh_token_not_found' ||
      /refresh_token_not_found/i.test(message) ||
      /invalid refresh token/i.test(message)
    );
  }
  return false;
}

export function markRecentSignIn(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(RECENT_SIGN_IN_STORAGE_KEY, String(Date.now()));
  } catch {
    // sessionStorage may be blocked in embed contexts
  }
}

export function hadRecentSignIn(nowMs = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = sessionStorage.getItem(RECENT_SIGN_IN_STORAGE_KEY);
    if (!raw) return false;
    const at = Number(raw);
    if (!Number.isFinite(at)) return false;
    return nowMs - at <= RECENT_SIGN_IN_WINDOW_MS;
  } catch {
    return false;
  }
}

export function clearRecentSignInMarker(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(RECENT_SIGN_IN_STORAGE_KEY);
  } catch {
    // ignore
  }
}

type CookieAdapter = {
  getAll: (keyHints: string[]) => Promise<Array<{ name: string; value: string }>>;
  setAll: (
    cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>,
  ) => Promise<void>;
};

async function clearStorageKeyAtScopes(
  adapter: CookieAdapter,
  storageKey: string,
  scopes: Array<Partial<CookieOptions>>,
): Promise<void> {
  await clearAuthCookiesAtScopes({
    getAll: (keyHints) => adapter.getAll(keyHints),
    setAll: (cookiesToSet) => adapter.setAll(cookiesToSet),
    storageKey,
    scopes,
  });
}

async function clearNamedCookieAtScopes(
  adapter: CookieAdapter,
  name: string,
  scopes: Array<Partial<CookieOptions>>,
): Promise<void> {
  const existing = await adapter.getAll([name]);
  const hasCookie = existing.some((cookie) => cookie.name === name);
  if (!hasCookie) return;
  await adapter.setAll(
    scopes.map((scope) => ({
      name,
      value: '',
      options: { path: '/', ...scope, maxAge: 0 },
    })),
  );
}

export async function clearSupabaseAuthCookiesWithAdapter(
  adapter: CookieAdapter,
  supabaseUrl: string,
  hostname?: string,
): Promise<void> {
  const storageKey = resolveSupabaseAuthStorageKey(supabaseUrl);
  const scopes = listAuthCookieClearScopes(hostname);
  await clearStorageKeyAtScopes(adapter, storageKey, scopes);
  await clearNamedCookieAtScopes(adapter, 'styleflo_sso_token', scopes);
}

export async function clearSupabaseAuthCookiesInBrowser(
  supabaseUrl: string,
  hostname?: string,
  options: { resetBrowserClient?: boolean } = {},
): Promise<void> {
  if (typeof document === 'undefined') return;
  const adapter: CookieAdapter = {
    async getAll() {
      const parsed = parse(document.cookie);
      return Object.keys(parsed).map((name) => ({
        name,
        value: parsed[name] ?? '',
      }));
    },
    async setAll(cookiesToSet) {
      cookiesToSet.forEach(({ name, value, options }) => {
        document.cookie = serialize(name, value, options);
      });
    },
  };
  await clearSupabaseAuthCookiesWithAdapter(
    adapter,
    supabaseUrl,
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : undefined),
  );
  if (options.resetBrowserClient) {
    resetSupabaseBrowserClient();
  }
}

export async function clearSupabaseAuthCookiesOnProxyResponse(
  request: NextRequest,
  response: NextResponse,
  supabaseUrl: string,
): Promise<void> {
  const hostname = request.nextUrl.hostname;
  const adapter: CookieAdapter = {
    async getAll() {
      return request.cookies.getAll().map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
      }));
    },
    async setAll(cookiesToSet) {
      cookiesToSet.forEach(({ name, value, options }) => {
        response.cookies.set(name, value, options);
        if (!value) {
          request.cookies.delete(name);
        } else {
          request.cookies.set(name, value);
        }
      });
    },
  };
  await clearSupabaseAuthCookiesWithAdapter(adapter, supabaseUrl, hostname);
}

export function isLoginForceReauth(request: NextRequest): boolean {
  if (request.nextUrl.pathname !== '/login') return false;
  const flag = request.nextUrl.searchParams.get(LOGIN_REAUTH_QUERY);
  return flag === '1' || flag === 'true';
}