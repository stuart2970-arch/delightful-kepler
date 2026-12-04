import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireTenantRole } from '@/lib/auth/require-tenant-role'
import { tenantRequiresFoundationCheckout } from '@/lib/billing/signup-checkout-gate'
import { billingCorsHeaders } from '@/lib/billing/app-origin-cors'

export const dynamic = 'force-dynamic'

function cors(req: Request) {
  return billingCorsHeaders(req)
}

function adminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Supabase environment variables are missing')
  }
  return createClient(supabaseUrl, supabaseKey)
}

/** Poll whether the Stripe webhook has activated the tenant after embedded checkout. */
export async function GET(req: Request) {
  const auth = await requireTenantRole(req, ['owner', 'admin', 'member'])
  if (!auth.ok) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: auth.response.status, headers: cors(req) })
  }

  const supabase = adminClient()
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_super_admin')
    .eq('id', auth.userId)
    .maybeSingle()

  const { data: tenant } = await supabase
    .from('tenants')
    .select('is_active, subscription_status')
    .eq('id', auth.tenantId)
    .maybeSingle()

  const needsCheckout = tenantRequiresFoundationCheckout({
    role: profile?.role,
    is_super_admin: profile?.is_super_admin,
    is_active: tenant?.is_active,
    subscription_status: tenant?.subscription_status,
  })

  return NextResponse.json(
    {
      ready: !needsCheckout,
      is_active: tenant?.is_active === true,
      subscription_status: tenant?.subscription_status || null,
    },
    { headers: cors(req) },
  )
}