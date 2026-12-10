'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { loadStripe } from '@stripe/stripe-js'
import { EmbeddedCheckoutProvider, EmbeddedCheckout } from '@stripe/react-stripe-js'
import {
  clearEmbeddedCheckoutPayload,
  readEmbeddedCheckoutPayload,
  stashEmbeddedCheckoutPayload,
} from '@/lib/navigation/embedded-checkout-nav'
import { dashboardFetch } from '@/lib/auth/dashboard-auth-headers'
import { publicAppPath } from '@/lib/env/public-app-url'
import { parseSignupAddonPriceParamsFromSearchParams } from '@/lib/billing/signup-addon-tier-params'

const publishableKey = (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '').trim()

function BillingCheckoutInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const stripePromise = useMemo(() => {
    if (!publishableKey) return null
    return loadStripe(publishableKey)
  }, [])

  const createSession = useCallback(async () => {
    const cached = readEmbeddedCheckoutPayload()
    const sessionIdParam = searchParams.get('session_id')
    if (cached?.clientSecret && (!sessionIdParam || cached.sessionId === sessionIdParam)) {
      setClientSecret(cached.clientSecret)
      setLoading(false)
      return
    }

    const plan = searchParams.get('plan') || searchParams.get('tier') || undefined
    const addonsRaw = searchParams.get('addons') || searchParams.get('addonCatalogIds')
    const returnUrl = searchParams.get('return_url') || searchParams.get('returnUrl') || undefined
    const addonCatalogId = searchParams.get('addonCatalogId') || undefined

    const body: Record<string, unknown> = {}
    if (addonCatalogId) {
      body.addonCatalogId = addonCatalogId
      const customPrice = searchParams.get('customPricePence')
      if (customPrice) body.customPricePence = Number(customPrice)
    } else if (plan) {
      body.plan = plan
      if (addonsRaw) body.addons = addonsRaw
      const signupPrices = parseSignupAddonPriceParamsFromSearchParams(searchParams)
      if (Object.keys(signupPrices).length > 0) {
        body.addonPrices = Object.fromEntries(
          Object.entries(signupPrices).map(([id, raw]) => [id, Number(raw)]),
        )
      }
    } else {
      body.plan = 'foundation'
    }
    if (returnUrl) body.returnUrl = returnUrl

    const res = await dashboardFetch('/api/billing/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (res.status === 409 && data.code === 'foundation_checkout_not_required') {
      const redirectTarget =
        typeof data.redirect === 'string' && data.redirect.startsWith('/')
          ? data.redirect
          : '/dashboard'
      router.replace(publicAppPath(redirectTarget))
      return
    }
    if (!res.ok) {
      setError(typeof data.error === 'string' ? data.error : 'Could not start checkout.')
      setLoading(false)
      return
    }
    const secret =
      typeof data.clientSecret === 'string'
        ? data.clientSecret
        : typeof data.client_secret === 'string'
          ? data.client_secret
          : ''
    const sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
    if (!secret) {
      setError('Checkout session did not include a client secret.')
      setLoading(false)
      return
    }
    stashEmbeddedCheckoutPayload({ clientSecret: secret, sessionId, returnUrl: data.returnUrl })
    setClientSecret(secret)
    setLoading(false)
  }, [router, searchParams])

  useEffect(() => {
    void createSession()
    return () => {
      clearEmbeddedCheckoutPayload()
    }
  }, [createSession])

  if (!publishableKey) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 bg-[#FAF9FC]">
        <p className="text-sm text-[#5C4D6B]">
          Stripe publishable key is not configured. Set NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY.
        </p>
      </main>
    )
  }

  if (loading) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6 bg-[#FAF9FC]">
        <p className="text-sm text-[#5C4D6B]">Preparing secure checkout…</p>
      </main>
    )
  }

  if (error || !clientSecret || !stripePromise) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 bg-[#FAF9FC]">
        <p className="text-sm text-[#5C4D6B]">{error || 'Unable to load checkout.'}</p>
        <button
          type="button"
          className="rounded-full bg-[#7E5FBB] px-5 py-2 text-sm font-semibold text-white"
          onClick={() => {
            setLoading(true)
            setError(null)
            void createSession()
          }}
        >
          Try again
        </button>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-[#FAF9FC] py-8 px-4">
      <div className="mx-auto w-full max-w-xl">
        <h1 className="mb-6 text-center text-xl font-semibold text-[#260475]">Complete your subscription</h1>
        <EmbeddedCheckoutProvider stripe={stripePromise} options={{ clientSecret }}>
          <EmbeddedCheckout />
        </EmbeddedCheckoutProvider>
      </div>
    </main>
  )
}

export default function BillingCheckoutClient() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen flex items-center justify-center p-6 bg-[#FAF9FC]">
          <p className="text-sm text-[#5C4D6B]">Loading checkout…</p>
        </main>
      }
    >
      <BillingCheckoutInner />
    </Suspense>
  )
}