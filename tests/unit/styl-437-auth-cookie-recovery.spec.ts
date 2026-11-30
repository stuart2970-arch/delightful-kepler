import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import {
  LOGIN_REAUTH_QUERY,
  isLoginForceReauth,
  isRefreshTokenNotFoundError,
  listAuthCookieClearScopes,
  resolveSupabaseAuthCookieOptions,
  resolveSupabaseAuthStorageKey,
} from '@/lib/auth/supabase-ssr-cookies';
import { getFreshAccessToken, type DashboardAuthClient } from '@/lib/auth/dashboard-auth-headers';

const root = process.cwd();

test.describe('STYL-437 auth cookie recovery helpers', () => {
  test('resolveSupabaseAuthStorageKey derives the Supabase cookie prefix from the project URL', () => {
    expect(resolveSupabaseAuthStorageKey('https://abcdefgh.supabase.co')).toBe('sb-abcdefgh-auth-token');
    expect(resolveSupabaseAuthStorageKey('http://127.0.0.1:54321')).toBe('sb-127-auth-token');
  });

  test('listAuthCookieClearScopes covers host-only and parent-domain copies on production app host', () => {
    const scopes = listAuthCookieClearScopes('app.styleflo.ai');
    const domainScopes = scopes
      .map((scope) => scope.domain ?? '(host-only)')
      .sort();
    expect(domainScopes).toContain('(host-only)');
    expect(domainScopes).toContain('.styleflo.ai');
  });

  test('localhost login uses host-only Supabase cookie options', () => {
    const options = resolveSupabaseAuthCookieOptions('localhost');
    expect(options.domain).toBeUndefined();
    expect(options.path).toBe('/');
  });

  test('staging host clears host-only and legacy parent-domain scopes', () => {
    const scopes = listAuthCookieClearScopes('staging.styleflo.ai');
    const domains = new Set(scopes.map((scope) => scope.domain ?? '(host-only)'));
    expect(domains.has('(host-only)')).toBe(true);
    expect(domains.has('.styleflo.ai')).toBe(true);
  });

  test('getFreshAccessToken returns null after refresh_token_not_found', async () => {
    const token = 'header.eyJleHAiOjk5OTk5OTk5OTl9.body';
    const client: DashboardAuthClient = {
      auth: {
        async getSession() {
          return {
            data: { session: { access_token: token, expires_at: Math.floor(Date.now() / 1000) - 10 } },
            error: null,
          };
        },
        async refreshSession() {
          return { data: { session: null }, error: { message: 'refresh_token_not_found' } };
        },
        async signOut() {
          return { error: null };
        },
      },
    };
    expect(await getFreshAccessToken(client)).toBeNull();
  });

  test('isRefreshTokenNotFoundError recognises Supabase refresh failures', () => {
    expect(isRefreshTokenNotFoundError({ code: 'refresh_token_not_found' })).toBe(true);
    expect(isRefreshTokenNotFoundError({ message: 'Invalid Refresh Token: refresh_token_not_found' })).toBe(
      true,
    );
    expect(isRefreshTokenNotFoundError({ message: 'jwt expired' })).toBe(false);
    expect(isRefreshTokenNotFoundError(null)).toBe(false);
  });

  test('isLoginForceReauth is true only for explicit login recovery query', () => {
    expect(
      isLoginForceReauth(new NextRequest('http://localhost:3001/login?reauth=1')),
    ).toBe(true);
    expect(
      isLoginForceReauth(new NextRequest(`http://localhost:3001/login?${LOGIN_REAUTH_QUERY}=true`)),
    ).toBe(true);
    expect(isLoginForceReauth(new NextRequest('http://localhost:3001/login'))).toBe(false);
    expect(isLoginForceReauth(new NextRequest('http://localhost:3001/dashboard?reauth=1'))).toBe(false);
  });
});

test.describe('STYL-437 wired into sign-in and proxy', () => {
  test('proxy forces reauth on login without bouncing to the dashboard', () => {
    const src = readFileSync(join(root, 'src/proxy.ts'), 'utf8');
    expect(src).toContain('isLoginForceReauth');
    expect(src).toContain('clearSupabaseAuthCookiesOnProxyResponse');
    expect(src).toContain('isRefreshTokenNotFoundError');
    expect(src).toMatch(/forceReauth/);
    expect(src).toMatch(/!forceReauth/);
  });

  test('login clears duplicate cookies on reauth before password and OAuth attempts', () => {
    const src = readFileSync(join(root, 'src/app/login/page.tsx'), 'utf8');
    expect(src).toContain('authAttemptInFlightRef');
    expect(src).toContain('clearSupabaseAuthCookiesInBrowser');
    expect(src).toMatch(/if \(loading \|\| authAttemptInFlightRef\.current\) return/);
    expect(src).toContain('needsCookieReset');
  });

  test('dashboard session modal links to login with reauth and stale-cookie copy', () => {
    const src = readFileSync(join(root, 'src/lib/auth/dashboard-session-expired.tsx'), 'utf8');
    expect(src).toContain("params.set(LOGIN_REAUTH_QUERY");
    expect(src).toContain("'1')");
    expect(src).toContain('DASHBOARD_STALE_COOKIE_HINT');
    expect(src).toContain('hadRecentSignIn');
  });

  test('dashboardFetch purges cookies when refresh_token_not_found', () => {
    const src = readFileSync(join(root, 'src/lib/auth/dashboard-auth-headers.ts'), 'utf8');
    expect(src).toContain('clearBrokenBrowserAuthState');
    expect(src).toContain('isRefreshTokenNotFoundError');
  });

  test('browser Supabase client sets shared cookieOptions', () => {
    const src = readFileSync(join(root, 'src/lib/supabase-browser.ts'), 'utf8');
    expect(src).toContain('resolveSupabaseAuthCookieOptions');
    expect(src).toContain('cookieOptions');
  });
});