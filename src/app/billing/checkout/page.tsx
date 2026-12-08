import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import {
  isFoundationBillingCheckoutPath,
  tenantRequiresFoundationCheckout,
} from '@/lib/billing/signup-checkout-gate'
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
      const { data: tenant } = await supabase
        .from('tenants')
        .select('is_active, subscription_status')
        .eq('id', profile.tenant_id)
        .maybeSingle()

      if (
        !tenantRequiresFoundationCheckout({
          role: profile.role,
          is_super_admin: profile.is_super_admin,
          is_active: tenant?.is_active,
          subscription_status: tenant?.subscription_status,
        })
      ) {
        redirect('/dashboard')
      }
    }
  }

  return <BillingCheckoutClient />
}