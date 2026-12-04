/**
 * Edge and client resolution of WordPress `sf_path` deep links.
 * The iframe entry is https://app.styleflo.ai/?sf_path=... so the path has to
 * be applied before the `/` → /dashboard bounce.
 */

import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'

const OUTER_SKIP = new Set(['sf_path', 'embed'])
const PRESERVE_OUTER = ['code', 'token_hash', 'next', 'type'] as const

function pathnameOf(path: string): string | null {
  try {
    return new URL(path, 'http://embed.local').pathname
  } catch {
    return null
  }
}

/** In-app path (optional query). Rejects off-site and self-redirects to `/`. */
export function safeInAppDestination(value: string | null | undefined): string | null {
  if (!isSafeRelativeAppPath(value)) return null
  const pathname = pathnameOf(value)
  if (!pathname || pathname === '/' || !isSafeRelativeAppPath(pathname)) return null
  return value
}

function withPreservedAuth(params: URLSearchParams, outer: URLSearchParams): URLSearchParams {
  const merged = new URLSearchParams(params)
  outer.forEach((value, key) => {
    if (OUTER_SKIP.has(key)) return
    if (!merged.has(key)) merged.set(key, value)
  })
  for (const key of PRESERVE_OUTER) {
    const value = outer.get(key)
    if (!value) continue
    if (key === 'next' && !isSafeRelativeAppPath(value)) {
      merged.delete('next')
      continue
    }
    merged.set(key, value)
  }
  return merged
}

function targetFrom(pathname: string, params: URLSearchParams): string | null {
  const query = params.toString()
  const target = query ? `${pathname}?${query}` : pathname
  if (!isSafeRelativeAppPath(target)) return null
  if (pathnameOf(target) === '/') return null
  return target
}

/**
 * Safe in-app path for an `sf_path` query. Outer `code`, `token_hash`, `next`,
 * and `type` are copied onto the destination. An unsafe `next` is dropped.
 * Returns null when `sf_path` is missing or not a same-app relative path.
 */
export function resolveSafeSfPathRedirect(searchParams: URLSearchParams): string | null {
  const safe = safeInAppDestination(searchParams.get('sf_path'))
  if (!safe) return null
  const parsed = new URL(safe, 'http://embed.local')
  if (parsed.pathname === '/') return null
  let merged = withPreservedAuth(parsed.searchParams, searchParams)
  const built = targetFrom(parsed.pathname, merged)
  if (built) return built
  merged = withPreservedAuth(parsed.searchParams, searchParams)
  merged.delete('next')
  return targetFrom(parsed.pathname, merged)
}
