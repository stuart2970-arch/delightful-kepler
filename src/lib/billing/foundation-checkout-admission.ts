import {
  tenantRequiresFoundationCheckout,
  type SignupCheckoutGateInput,
} from '@/lib/billing/signup-checkout-gate'

export type FoundationCheckoutAdmissionInput = SignupCheckoutGateInput & {
  /** When known, blocks duplicate Foundation signup checkout for paying workspaces. */
  hasActiveFoundationSubscription?: boolean | null
}

/**
 * True when embedded Foundation checkout must not start (super admin, or signup-complete
 * tenant that already has a billable Foundation subscription). Active tenants without
 * Foundation in Stripe may still checkout (dashboard Subscribe).
 */
export function shouldBlockEmbeddedFoundationCheckout(input: FoundationCheckoutAdmissionInput): boolean {
  if (input.is_super_admin === true) return true
  if (tenantRequiresFoundationCheckout(input)) return false
  if (input.hasActiveFoundationSubscription === true) return true
  return false
}