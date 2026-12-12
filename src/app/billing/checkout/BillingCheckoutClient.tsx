'use client'

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { loadStripe } from '@stripe/stripe-js'
import { EmbeddedCheckoutProvider, EmbeddedCheckout } from '@stripe/react-stripe-js'
import type { EmbeddedCheckoutMode } from '@/lib/billing/embedded-checkout'
import {
  embeddedCheckoutDocumentTitle,
  embeddedCheckoutPageHeading,
  resolveEmbeddedCheckoutMode,
} from '@/lib/billing/embedded-checkout-page-copy'
import {
  clearEmbeddedCheckoutPayload,
  readEmbeddedCheckoutPayload,
  stashEmbeddedCheckoutPayload,
} from '@/lib/navigation/embedded-checkout-nav'
import { dashboardFetch } from '@/lib/auth/dashboard-auth-headers'
import { publicAppPath } from '@/lib/env/public-app-url'
import { parseSignupAddonPriceParamsFromSearchParams } from '@/lib/billing/signup-addon-tier-params'

const publishableKey = (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '').trim()

async function fetchCheckoutModeFromSession(
  sessionId: string,
): Promise<EmbeddedCheckoutMode | null> {
  const res = await dashboardFetch(
    `/api/billing/session-details?session_id=${encodeURIComponent(sessionId)}`,
  )
  if (!res.ok) return null
  const data = await res.json().catch(() => ({}))
  return resolveEmbeddedCheckoutMode({
    mode: data.mode,
    addonCatalogId: data.addon_catalog_id,
    sessionId,
  })
}

function BillingCheckoutInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [checkoutMode, setCheckoutMode] = useState<EmbeddedCheckoutMode>('subscription')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const stripePromise = useMemo(() => {
    if (!publishableKey) return null
    return loadStripe(publishableKey)
  }, [])

  const applyCheckoutMode = useCallback((mode: EmbeddedCheckoutMode) => {
    setCheckoutMode(mode)
  }, [])

  const resolveAndApplyMode = useCallback(
    async (input: {
      mode?: unknown
      addonCatalogId?: unknown
      sessionId: string
      cachedMode?: EmbeddedCheckoutMode
    }) => {
      if (input.cachedMode) {
        applyCheckoutMode(input.cachedMode)
        return
      }
      const fromPayload = resolveEmbeddedCheckoutMode({
        mode: input.mode,
        addonCatalogId: input.addonCatalogId,
        sessionId: input.sessionId,
      })
      if (input.mode === 'payment' || input.mode === 'subscription') {
        applyCheckoutMode(fromPayload)
        return
      }
      const fromApi = await fetchCheckoutModeFromSession(input.sessionId)
      applyCheckoutMode(fromApi ?? fromPayload)
    },
    [applyCheckoutMode],
  )

  const createSession = useCallback(async () => {
    const cached = readEmbeddedCheckoutPayload()
    const sessionIdParam = searchParams.get('session_id')
    if (cached?.clientSecret && (!sessionIdParam || cached.sessionId === sessionIdParam)) {
      setClientSecret(cached.clientSecret)
      await resolveAndApplyMode({
        mode: cached.checkoutMode,
        sessionId: cached.sessionId,
        cachedMode: cached.checkoutMode,
      })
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
    const resolvedMode = resolveEmbeddedCheckoutMode({
      mode: data.mode,
      addonCatalogId:
        addonCatalogId ||
        (typeof data.metadata === 'object' && data.metadata !== null
          ? (data.metadata as Record<string, string>).addon_catalog_id
          : undefined),
      sessionId,
    })
    stashEmbeddedCheckoutPayload({
      clientSecret: secret,
      sessionId,
      returnUrl: data.returnUrl,
      checkoutMode: resolvedMode,
    })
    setClientSecret(secret)
    applyCheckoutMode(resolvedMode)
    setLoading(false)
  }, [router, searchParams, resolveAndApplyMode, applyCheckoutMode])

  useEffect(() => {
    let cancelled = false
    const boot = async () => {
      await createSession()
      if (cancelled) return
    }
    void boot()
    return () => {
      cancelled = true
      clearEmbeddedCheckoutPayload()
    }
  }, [createSession])

  useLayoutEffect(() => {
    if (loading || error || !clientSecret) return
    document.title = embeddedCheckoutDocumentTitle(checkoutMode)
  }, [loading, error, clientSecret, checkoutMode])

  const pageHeading = embeddedCheckoutPageHeading(checkoutMode)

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
        <h1 className="mb-6 text-center text-xl font-semibold text-[#260475]">{pageHeading}</h1>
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