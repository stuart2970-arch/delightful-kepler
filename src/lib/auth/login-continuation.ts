/**
 * Single navigation for /login when an email link lands with `code` or
 * `token_hash`. Keeps a validated `next` and does not compete with sf_path.
 */

import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'

export function hasLoginAuthContinuation(searchParams: URLSearchParams): boolean {
  if (searchParams.get('code')) return true
  return Boolean(searchParams.get('token_hash') && searchParams.get('type'))
}

/** Relative path to assign once, or null when this request is not an email continuation. */
export function loginAuthContinuationPath(search: string): string | null {
  const raw = search.startsWith('?') ? search.slice(1) : search
  const params = new URLSearchParams(raw)
  const next = params.get('next')
  const safeNext = isSafeRelativeAppPath(next) ? next : null

  const code = params.get('code')
  if (code) {
    const out = new URLSearchParams()
    out.set('code', code)
    if (safeNext) out.set('next', safeNext)
    const target = `/auth/callback?${out.toString()}`
    if (isSafeRelativeAppPath(target)) return target
    return `/auth/callback?code=${encodeURIComponent(code)}`
  }

  const tokenHash = params.get('token_hash')
  const type = params.get('type')
  if (tokenHash && type) {
    const out = new URLSearchParams()
    out.set('token_hash', tokenHash)
    out.set('type', type)
    if (safeNext) out.set('next', safeNext)
    const target = `/auth/confirm?${out.toString()}`
    return isSafeRelativeAppPath(target) ? target : null
  }

  return null
}
