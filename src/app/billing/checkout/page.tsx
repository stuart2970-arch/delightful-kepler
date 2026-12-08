import { createServerClient } from '@supabase/ssr'
import { createClient } from '@supabase/supabase-js'
import Stripe from 'stripe'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { shouldBlockEmbeddedFoundationCheckout } from '@/lib/billing/foundation-checkout-admission'
import { lookupHasActiveFoundationSubscription } from '@/lib/billing/foundation-subscription'
import { isFoundationBillingCheckoutPath } from '@/lib/billing/signup-checkout-gate'
import BillingCheckoutClient from './BillingCheckoutClient'

export const dynamic = 'force-dynamic'

async function createSupabaseServerClient() {
  const cookieStore = await cookies()
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !key) {
    throw new Error('Missing Supabase environment variables')
  }
  return createServerClient(supabaseUrl, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll()
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
        } catch {
          // Ignored when called from a Server Component without mutable cookies.
        }
      },
    },
  })
}

function adminSupabase() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing Supabase service role configuration')
  }
  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function requestLooksLikeFoundationCheckout(
  searchParams: Record<string, string | string[] | undefined>,
): boolean {
  const pairs: string[][] = []
  for (const [key, value] of Object.entries(searchParams)) {
    if (typeof value === 'string') {
      pairs.push([key, value])
      continue
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        pairs.push([key, entry])
      }
    }
  }
  const qs = new URLSearchParams(pairs).toString()
  const path = qs ? `/billing/checkout?${qs}` : '/billing/checkout'
  return isFoundationBillingCheckoutPath(path)
}

export default async function BillingCheckoutPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const resolvedSearchParams = props.searchParams ? await props.searchParams : {}

  if (requestLooksLikeFoundationCheckout(resolvedSearchParams)) {
    const supabase = await createSupabaseServerClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      redirect('/login')
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('tenant_id, role, is_super_admin')
      .eq('id', user.id)
      .maybeSingle()

    if (profile?.tenant_id) {
      const admin = adminSupabase()
      const { data: tenant } = await admin
        .from('tenants')
        .select('is_active, subscription_status, stripe_customer_id')
        .eq('id', profile.tenant_id)
        .maybeSingle()

      const apiKey = process.env.STRIPE_SECRET_KEY || 'sk_test_mock'
      const stripe = new Stripe(apiKey, { apiVersion: '2023-10-16' as any })
      const hasActiveFoundationSubscription = await lookupHasActiveFoundationSubscription({
        supabase: admin,
        stripeCustomerId: tenant?.stripe_customer_id,
        stripe,
      })

      if (
        shouldBlockEmbeddedFoundationCheckout({
          role: profile.role,
          is_super_admin: profile.is_super_admin,
          is_active: tenant?.is_active,
          subscription_status: tenant?.subscription_status,
          hasActiveFoundationSubscription,
        })
      ) {
        redirect('/dashboard')
      }
    }
  }

  return <BillingCheckoutClient />
}