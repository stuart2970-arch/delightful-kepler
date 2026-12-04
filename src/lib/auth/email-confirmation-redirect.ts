/**
 * STYL-420: Cross-device email confirmation via token_hash + verifyOtp (no PKCE code verifier).
 */

import { embedAwarePublicPath, embedParentAppEntryUrl } from '@/lib/env/embed-parent'
import { publicAppPath } from '@/lib/env/public-app-url'
import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'
import {
  buildSignupCheckoutPath,
  resolvePostSignupCheckoutNext,
} from '@/lib/billing/signup-checkout-gate'

export const EMAIL_CONFIRM_OTP_TYPES = new Set([
  'signup',
  'email',
  'email_change',
  'invite',
  'magiclink',
  'recovery',
])

export function isEmailConfirmOtpType(type: string | null | undefined): boolean {
  const normalized = (type || '').trim().toLowerCase()
  return EMAIL_CONFIRM_OTP_TYPES.has(normalized)
}

export function buildEmailSignupRedirectUrl(
  nextPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const next = nextPath || buildSignupCheckoutPath({ returnUrl: '/payment-confirmed' })
  return embedAwarePublicPath(`/auth/callback?next=${encodeURIComponent(next)}`, env)
}

function embedEmailViaParent(env: NodeJS.ProcessEnv): boolean {
  return (env.NEXT_PUBLIC_EMBED_EMAIL_VIA_PARENT || '').trim().toLowerCase() === 'true'
}

/** Password-reset emails. Parent shell when NEXT_PUBLIC_EMBED_EMAIL_VIA_PARENT is on. */
export function buildPasswordRecoveryRedirectUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (embedEmailViaParent(env)) {
    return embedParentAppEntryUrl('/login', { type: 'recovery' }, env)
  }
  return embedAwarePublicPath('/login?type=recovery', env)
}

export function buildTokenHashConfirmUrl(
  type: 'signup' | 'email' = 'signup',
  nextPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const params: Record<string, string> = { type }
  if (nextPath && isSafeRelativeAppPath(nextPath)) params.next = nextPath
  if (embedEmailViaParent(env)) {
    return embedParentAppEntryUrl('/auth/confirm', params, env)
  }
  const base = publicAppPath('/auth/confirm', env)
  return `${base}?${new URLSearchParams(params).toString()}`
}

export function resolveAuthCallbackNext(options: {
  requestedNext: string | null
  type: string | null
  userMetadata: Record<string, unknown> | null | undefined
}): string {
  const raw = (options.requestedNext || '').trim()
  if (isSafeRelativeAppPath(raw)) {
    return raw
  }
  if (options.type === 'signup' || options.type === 'email') {
    return resolvePostSignupCheckoutNext(options.userMetadata)
  }
  return '/dashboard'
}

export function shouldPreferTokenHashOverPkceCode(searchParams: URLSearchParams): boolean {
  if (searchParams.get('token_hash')) return true
  return false
}