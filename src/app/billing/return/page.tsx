'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { dashboardFetch } from '@/lib/auth/dashboard-auth-headers'
import { isSafeRelativeAppPath } from '@/lib/auth/safe-redirect'

type SessionDetails = {
  status?: string
  payment_status?: string
}

function ReturnInner() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const sessionId = searchParams.get('session_id') || searchParams.get('sessionId') || ''
  const afterRaw = searchParams.get('after') || '/payment-confirmed'

  const [phase, setPhase] = useState<'loading' | 'open' | 'complete' | 'error'>('loading')
  const [message, setMessage] = useState('Confirming your payment…')

  useEffect(() => {
    let cancelled = false
    let pollTimer: ReturnType<typeof setTimeout> | undefined

    const afterPath = (() => {
      if (isSafeRelativeAppPath(afterRaw)) return afterRaw
      try {
        const path = new URL(afterRaw, 'http://local').pathname
        return isSafeRelativeAppPath(path) ? path : '/payment-confirmed'
      } catch {
        return '/payment-confirmed'
      }
    })()

    async function pollActivation(attempt: number): Promise<void> {
      const res = await dashboardFetch('/api/billing/foundation-activation')
      if (cancelled) return
      if (res.ok) {
        const body = await res.json().catch(() => ({}))
        if (body.ready === true) {
          const dest =
            afterPath === '/payment-confirmed' && sessionId
              ? `${afterPath}?session_id=${encodeURIComponent(sessionId)}&checkout_status=success`
              : afterPath
          router.replace(dest)
          return
        }
      }
      if (attempt >= 12) {
        setPhase('complete')
        setMessage('Payment received. Your workspace is still finishing setup — refresh in a moment or open the dashboard.')
        return
      }
      pollTimer = setTimeout(() => {
        void pollActivation(attempt + 1)
      }, 1500)
    }

    async function run() {
      if (!sessionId) {
        setPhase('error')
        setMessage('Missing checkout session.')
        return
      }

      try {
        const res = await fetch(
          `/api/billing/session-details?session_id=${encodeURIComponent(sessionId)}`,
        )
        if (!res.ok) {
          setPhase('error')
          setMessage('Could not verify checkout status.')
          return
        }
        const details = (await res.json()) as SessionDetails
        if (cancelled) return

        if (details.status === 'open') {
          setPhase('open')
          setMessage('Checkout was not completed.')
          return
        }

        setPhase('complete')
        setMessage('Payment successful. Activating your account…')
        await pollActivation(0)
      } catch {
        if (!cancelled) {
          setPhase('error')
          setMessage('Could not verify checkout status.')
        }
      }
    }

    void run()

    return () => {
      cancelled = true
      if (pollTimer) clearTimeout(pollTimer)
    }
  }, [sessionId, afterRaw, router])

  if (phase === 'open') {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 bg-[#FAF9FC]">
        <p className="text-sm text-[#5C4D6B]">{message}</p>
        <button
          type="button"
          className="rounded-full bg-[#7E5FBB] px-5 py-2 text-sm font-semibold text-white"
          onClick={() => router.replace('/billing/checkout?plan=foundation')}
        >
          Return to checkout
        </button>
      </main>
    )
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6 bg-[#FAF9FC]">
      <p className="text-sm text-[#5C4D6B]">{message}</p>
    </main>
  )
}

export default function BillingReturnPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen flex items-center justify-center p-6 bg-[#FAF9FC]">
          <p className="text-sm text-[#5C4D6B]">Loading…</p>
        </main>
      }
    >
      <ReturnInner />
    </Suspense>
  )
}