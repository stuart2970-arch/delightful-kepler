/**
 * Stripe Checkout success and cancel URLs.
 * A WordPress https://styleflo.ai/app return stays on that shell.
 * Cancel of the payment-confirmed page uses /register on the same shell,
 * never the app host.
 */

import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'
import { embedParentAppEntryUrl } from '@/lib/env/embed-parent'
import {
  isAllowedEmbedParentReturnUrl,
  publicAppPath,
  safePublicReturnUrl,
} from '@/lib/env/public-app-url'

export function embedEmailViaParent(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.NEXT_PUBLIC_EMBED_EMAIL_VIA_PARENT || '').trim().toLowerCase() === 'true'
}

function pathnameOf(value: string): string | null {
  try {
    return new URL(value, 'http://embed.local').pathname
  } catch {
    return null
  }
}

function parentShellUrl(path: string, origin: string, env: NodeJS.ProcessEnv): string {
  return embedParentAppEntryUrl(path, {}, {
    ...env,
    NEXT_PUBLIC_EMBED_PARENT_URL: origin,
  })
}

/** Cancel stays on the WordPress /app shell. The success page cancels to register. */
export function embedParentCancelUrl(parentHref: string, env: NodeJS.ProcessEnv = process.env): string {
  const url = new URL(parentHref)
  const raw = url.searchParams.get('sf_path')
  if (raw && isSafeRelativeAppPath(raw)) {
    const path = pathnameOf(raw)
    if (path && path !== '/payment-confirmed') return parentHref
  }
  return parentShellUrl('/register', url.origin, env)
}

export function resolvePlanCheckoutUrls(
  returnUrl: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  fallbacks?: { confirmedUrl?: string; registerUrl?: string },
): { successUrl: string; cancelUrl: string } {
  const viaParent = embedEmailViaParent(env)
  const appConfirmed = fallbacks?.confirmedUrl || publicAppPath('/payment-confirmed', env)
  const appRegister = fallbacks?.registerUrl || publicAppPath('/register', env)
  const successFallback = viaParent
    ? embedParentAppEntryUrl('/payment-confirmed', {}, env)
    : appConfirmed
  const cancelFallback = viaParent
    ? embedParentAppEntryUrl('/register', {}, env)
    : appRegister

  if (isAllowedEmbedParentReturnUrl(returnUrl, env)) {
    const parent = new URL(String(returnUrl).trim()).href
    return {
      successUrl: parent,
      cancelUrl: embedParentCancelUrl(parent, env),
    }
  }

  const safeSuccess = safePublicReturnUrl(returnUrl, successFallback, env)
  const safeCancel = safePublicReturnUrl(returnUrl, cancelFallback, env)

  if (isAllowedEmbedParentReturnUrl(safeSuccess, env) || isAllowedEmbedParentReturnUrl(safeCancel, env)) {
    const successUrl = isAllowedEmbedParentReturnUrl(safeSuccess, env) ? safeSuccess : successFallback
    const cancelBase = isAllowedEmbedParentReturnUrl(safeCancel, env) ? safeCancel : cancelFallback
    return {
      successUrl,
      cancelUrl: embedParentCancelUrl(cancelBase, env),
    }
  }

  if (viaParent) {
    const successPath = pathnameOf(safeSuccess)
    if (successPath === '/payment-confirmed' || successPath === '/register') {
      return {
        successUrl: successPath === '/register' ? cancelFallback : successFallback,
        cancelUrl: cancelFallback,
      }
    }
  }

  try {
    const path = new URL(safeCancel).pathname
    if (path === '/payment-confirmed' || path === '/app') {
      return { successUrl: safeSuccess, cancelUrl: cancelFallback }
    }
    return { successUrl: safeSuccess, cancelUrl: safeCancel }
  } catch {
    return { successUrl: successFallback, cancelUrl: cancelFallback }
  }
}
