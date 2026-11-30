/**
 * STYL-203: Browser Supabase client helper.
 * Must not throw at module load or during SSR/prerender of client pages —
 * only when a caller actually needs the client (effects / event handlers).
 */
import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveSupabaseAuthCookieOptions } from '@/lib/auth/supabase-ssr-cookies';

let cached: SupabaseClient | null = null;

/** Drop the singleton after auth cookies are purged so storage re-reads from document.cookie. */
export function resetSupabaseBrowserClient(): void {
  cached = null;
}

export function getSupabaseBrowserClient(): SupabaseClient {
  if (cached) return cached;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Supabase environment variables are missing');
  }

  const hostname =
    typeof window !== 'undefined' ? window.location.hostname : undefined;
  cached = createBrowserClient(supabaseUrl, supabaseAnonKey, {
    cookieOptions: resolveSupabaseAuthCookieOptions(hostname),
  });
  return cached;
}

/** True when public Supabase env is present (safe to call during prerender). */
export function hasSupabaseBrowserEnv(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim(),
  );
}
