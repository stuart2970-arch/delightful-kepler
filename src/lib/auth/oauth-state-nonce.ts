import { createAdminClient } from '@/utils/supabase-admin'

/**
 * Mark an OAuth state nonce as consumed. Returns false when the nonce was already used (replay).
 */
export async function consumeOAuthStateNonce(nonce: string, expMs: number): Promise<boolean> {
  const trimmed = (nonce || '').trim()
  if (!trimmed) return false
  const supabase = createAdminClient()
  const expiresAt = new Date(expMs).toISOString()

  const { error } = await supabase.from('oauth_state_nonces').insert({
    nonce: trimmed,
    expires_at: expiresAt,
  })

  if (error) {
    if (error.code === '23505') return false
    if (error.code === '42P01') {
      console.warn('[oauth-state-nonce] oauth_state_nonces table missing; replay protection disabled until migration runs')
      return true
    }
    throw new Error(`oauth_state_nonces insert failed: ${error.message}`)
  }

  void supabase.rpc('purge_expired_oauth_state_nonces').then(({ error: purgeErr }) => {
    if (purgeErr) console.warn('[oauth-state-nonce] purge_expired_oauth_state_nonces failed:', purgeErr.message)
  })

  return true
}