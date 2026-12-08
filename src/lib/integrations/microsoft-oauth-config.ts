import { isMockOAuthCodeAllowed } from '@/lib/env/allow-mock-oauth'
import { isLiveSupabaseUrl, resolveAppEnv, type EnvLike } from '@/lib/env/live-supabase-guard'

const MOCK_CLIENT_ID = 'mock_microsoft_client_id'

/**
 * Resolve Microsoft OAuth client id for authorize. Production requires a real id;
 * non-production may use the gated mock client when mocks are allowed or in test runs.
 */
export function resolveMicrosoftOAuthClientId(env: EnvLike & { MICROSOFT_CLIENT_ID?: string; AZURE_CLIENT_ID?: string; PLAYWRIGHT_TEST?: string; NODE_ENV?: string } = process.env): string | null {
  const raw = (env.MICROSOFT_CLIENT_ID || env.AZURE_CLIENT_ID || '').trim()
  if (raw && raw !== MOCK_CLIENT_ID) return raw
  if (resolveAppEnv(env) === 'production') return null
  if (isLiveSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL) || isLiveSupabaseUrl(env.SUPABASE_URL)) return null

  const nodeEnv = (env.NODE_ENV || '').trim()
  const playwright = (env.PLAYWRIGHT_TEST || '').trim() === 'true'
  if (isMockOAuthCodeAllowed(env) || nodeEnv === 'test' || playwright) {
    return raw || MOCK_CLIENT_ID
  }
  return null
}

export function isMockMicrosoftOAuthClientId(clientId: string | null | undefined): boolean {
  return (clientId || '').trim() === MOCK_CLIENT_ID
}