'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { browserAuthHeaders } from '@/lib/auth/client-auth-headers'
import { DESIGNMYNIGHT_BOOKING_MODE } from '@/lib/designmynight/constants'
import { useDashboardStore } from '../../lib/store'

type DashboardStatus = {
  connected: boolean
  venueId: string | null
  defaultBookingType: string | null
  enabled: boolean
  connectedAt: string | null
  hasCredentials: boolean
  bookingMode: string | null
}

type TestFeedback = {
  kind: 'success' | 'error' | 'info'
  message: string
} | null

const emptyStatus = (): DashboardStatus => ({
  connected: false,
  venueId: null,
  defaultBookingType: null,
  enabled: false,
  connectedAt: null,
  hasCredentials: false,
  bookingMode: null,
})

export default function DesignMyNightConnectionCard() {
  const { tenantId, setBookingMode } = useDashboardStore()
  const [status, setStatus] = useState<DashboardStatus>(emptyStatus())
  const [venueId, setVenueId] = useState('')
  const [appId, setAppId] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [defaultBookingType, setDefaultBookingType] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isTesting, setIsTesting] = useState(false)
  const [isDisconnecting, setIsDisconnecting] = useState(false)
  const [feedback, setFeedback] = useState<TestFeedback>(null)
  const [loadError, setLoadError] = useState('')
  const [statusReady, setStatusReady] = useState(false)
  const formHydratedRef = useRef(false)
  const venueInputRef = useRef<HTMLInputElement>(null)
  const appIdInputRef = useRef<HTMLInputElement>(null)
  const apiKeyInputRef = useRef<HTMLInputElement>(null)
  const bookingTypeInputRef = useRef<HTMLInputElement>(null)

  const applyStatus = useCallback((next: DashboardStatus, syncForm: boolean) => {
    setStatus(next)
    if (!syncForm) return
    setVenueId(next.venueId || '')
    setDefaultBookingType(next.defaultBookingType || '')
    setAppId('')
    setApiKey('')
  }, [])

  const readForm = useCallback(() => ({
    venueId: venueInputRef.current?.value.trim() || venueId,
    appId: appIdInputRef.current?.value.trim() || appId,
    apiKey: apiKeyInputRef.current?.value.trim() || apiKey,
    defaultBookingType: bookingTypeInputRef.current?.value.trim() || defaultBookingType,
  }), [venueId, appId, apiKey, defaultBookingType])

  const loadStatus = useCallback(async () => {
    if (!tenantId) return
    setIsLoading(true)
    setLoadError('')
    try {
      const res = await fetch(`/api/integrations/designmynight?tenantId=${encodeURIComponent(tenantId)}`, {
        headers: await browserAuthHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || 'Could not load DesignMyNight status')
      }
      const syncForm = !formHydratedRef.current
      applyStatus({
        connected: Boolean(data.connected),
        venueId: data.venueId ?? null,
        defaultBookingType: data.defaultBookingType ?? null,
        enabled: Boolean(data.enabled),
        connectedAt: data.connectedAt ?? null,
        hasCredentials: Boolean(data.hasCredentials),
        bookingMode: data.bookingMode ?? null,
      }, syncForm)
      formHydratedRef.current = true
      setStatusReady(true)
    } catch (error: unknown) {
      setLoadError(error instanceof Error ? error.message : 'Could not load DesignMyNight status')
    } finally {
      setIsLoading(false)
    }
  }, [tenantId, applyStatus])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const handleTestConnection = async () => {
    setIsTesting(true)
    setFeedback({ kind: 'info', message: 'Testing connection…' })
    const fields = readForm()
    if (!fields.venueId || (!status.hasCredentials && (!fields.appId || !fields.apiKey))) {
      setIsTesting(false)
      setFeedback({
        kind: 'error',
        message: 'Enter the Venue ID, App ID and API key to test the connection.',
      })
      return
    }
    try {
      const res = await fetch('/api/integrations/designmynight/test', {
        method: 'POST',
        headers: await browserAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tenantId,
          venueId: fields.venueId,
          appId: fields.appId,
          apiKey: fields.apiKey,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 401 || res.status === 403) {
        setFeedback({ kind: 'error', message: data.error || 'You do not have permission to test this connection.' })
        return
      }
      if (data.ok) {
        setFeedback({ kind: 'success', message: 'Connection successful. DesignMyNight accepted those credentials.' })
        return
      }
      setFeedback({ kind: 'error', message: data.error || 'Connection test failed.' })
    } catch (error: unknown) {
      setFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not test the connection.',
      })
    } finally {
      setIsTesting(false)
    }
  }

  const handleSave = async () => {
    setIsSaving(true)
    setFeedback(null)
    const fields = readForm()
    try {
      const res = await fetch('/api/integrations/designmynight', {
        method: 'PUT',
        headers: await browserAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          tenantId,
          venueId: fields.venueId,
          appId: fields.appId,
          apiKey: fields.apiKey,
          defaultBookingType: fields.defaultBookingType || null,
          enabled: true,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setFeedback({ kind: 'error', message: data.error || 'Could not save DesignMyNight settings.' })
        return
      }
      applyStatus({
        connected: Boolean(data.connected),
        venueId: data.venueId ?? venueId,
        defaultBookingType: data.defaultBookingType ?? (defaultBookingType || null),
        enabled: data.enabled !== false,
        connectedAt: data.connectedAt ?? null,
        hasCredentials: Boolean(data.hasCredentials),
        bookingMode: data.bookingMode ?? DESIGNMYNIGHT_BOOKING_MODE,
      }, true)
      setBookingMode(DESIGNMYNIGHT_BOOKING_MODE)
      setFeedback({ kind: 'success', message: 'DesignMyNight is connected. Credentials are stored encrypted and are not shown again.' })
    } catch (error: unknown) {
      setFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not save DesignMyNight settings.',
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleDisconnect = async () => {
    if (!confirm('Disconnect DesignMyNight? StyleFlo will stop using Access Collins for bookings.')) return
    setIsDisconnecting(true)
    setFeedback(null)
    try {
      const res = await fetch(`/api/integrations/designmynight?tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'DELETE',
        headers: await browserAuthHeaders(),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setFeedback({ kind: 'error', message: data.error || 'Could not disconnect DesignMyNight.' })
        return
      }
      applyStatus(emptyStatus(), true)
      if (data.bookingMode) setBookingMode(data.bookingMode)
      setFeedback({ kind: 'success', message: 'DesignMyNight has been disconnected.' })
    } catch (error: unknown) {
      setFeedback({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not disconnect DesignMyNight.',
      })
    } finally {
      setIsDisconnecting(false)
    }
  }

  const connectedLabel = status.connected && status.hasCredentials
    ? (status.enabled ? 'Connected' : 'Saved, disabled')
    : 'Not connected'

  return (
    <div
      className="bg-white border border-[#f2f3f5] p-6 rounded-2xl shadow-sm space-y-4"
      data-testid="designmynight-integration-card"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-[#260475]">DesignMyNight (Access Collins)</h3>
          <p className="text-xs text-[#434549] mt-0.5">
            Connect your venue so StyleFlo can check availability and create bookings through DesignMyNight.
          </p>
        </div>
        <div
          className={`px-3.5 py-1.5 rounded-full text-xs font-bold border shadow-sm shrink-0 self-start sm:self-auto ${
            status.connected && status.enabled
              ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
              : 'bg-[#f9f9fb] border-[#f2f3f5] text-[#434549]'
          }`}
          data-testid="designmynight-connection-badge"
          data-ready={statusReady ? 'true' : 'false'}
        >
          {isLoading ? 'Loading…' : connectedLabel}
        </div>
      </div>

      <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-xl">
        <p className="text-xs text-amber-900 font-medium" data-testid="designmynight-handoff-note">
          Deposits and pre-orders hand off to DesignMyNight&apos;s payment link. StyleFlo does not take card payments for those steps.
        </p>
      </div>

      {loadError ? (
        <p className="text-xs text-rose-700 font-medium" role="alert">{loadError}</p>
      ) : null}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <label htmlFor="designmynight-venue-id" className="block text-xs font-semibold text-[#212326] mb-1.5">
            Venue ID
          </label>
          <input
            id="designmynight-venue-id"
            data-testid="designmynight-venue-id"
            ref={venueInputRef}
            type="text"
            value={venueId}
            onChange={(e) => setVenueId(e.target.value)}
            autoComplete="off"
            className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#65bd7d] placeholder-gray-400"
            placeholder="DesignMyNight venue id"
          />
        </div>
        <div>
          <label htmlFor="designmynight-app-id" className="block text-xs font-semibold text-[#212326] mb-1.5">
            App ID
          </label>
          <input
            id="designmynight-app-id"
            data-testid="designmynight-app-id"
            ref={appIdInputRef}
            type="password"
            value={appId}
            onChange={(e) => setAppId(e.target.value)}
            autoComplete="off"
            className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#65bd7d] placeholder-gray-400"
            placeholder={status.hasCredentials ? 'Saved — enter a new App ID to replace' : 'DesignMyNight App ID'}
          />
        </div>
        <div>
          <label htmlFor="designmynight-api-key" className="block text-xs font-semibold text-[#212326] mb-1.5">
            API key
          </label>
          <input
            id="designmynight-api-key"
            data-testid="designmynight-api-key"
            ref={apiKeyInputRef}
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="new-password"
            className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#65bd7d] placeholder-gray-400"
            placeholder={status.hasCredentials ? 'Saved — enter a new API key to replace' : 'DesignMyNight API key'}
          />
        </div>
        <div className="md:col-span-2">
          <label htmlFor="designmynight-booking-type" className="block text-xs font-semibold text-[#212326] mb-1.5">
            Default booking type (optional)
          </label>
          <input
            id="designmynight-booking-type"
            data-testid="designmynight-booking-type"
            ref={bookingTypeInputRef}
            type="text"
            value={defaultBookingType}
            onChange={(e) => setDefaultBookingType(e.target.value)}
            autoComplete="off"
            className="w-full h-[50px] bg-white border border-[#f2f3f5] rounded-[6px] px-3.5 py-2 text-sm text-[#212326] focus:outline-none focus:border-[#65bd7d] placeholder-gray-400"
            placeholder="e.g. table"
          />
        </div>
      </div>

      {feedback ? (
        <p
          data-testid="designmynight-feedback"
          role="status"
          className={`text-xs font-medium rounded-xl px-3 py-2 ${
            feedback.kind === 'success'
              ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
              : feedback.kind === 'error'
                ? 'bg-rose-50 text-rose-800 border border-rose-200'
                : 'bg-blue-50 text-blue-900 border border-blue-200'
          }`}
        >
          {feedback.message}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <button
          type="button"
          onClick={handleTestConnection}
          disabled={isTesting || isSaving || isDisconnecting}
          data-testid="designmynight-test-connection"
          className="bg-white text-[#212326] hover:bg-[#f9f9fb] text-xs font-semibold px-[29px] py-[13px] rounded-[4px] border border-[#f2f3f5] disabled:opacity-50 transition-colors shadow-sm"
        >
          {isTesting ? 'Testing…' : 'Test connection'}
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={isSaving || isTesting || isDisconnecting}
          data-testid="designmynight-save"
          className="awb-btn text-sm shadow-sm disabled:opacity-50"
        >
          {isSaving ? 'Saving…' : (status.connected ? 'Save' : 'Save / Connect')}
        </button>
        {status.connected ? (
          <button
            type="button"
            onClick={handleDisconnect}
            disabled={isDisconnecting || isSaving}
            data-testid="designmynight-disconnect"
            className="text-xs font-bold text-rose-700 underline disabled:opacity-50"
          >
            {isDisconnecting ? 'Disconnecting…' : 'Disconnect'}
          </button>
        ) : null}
      </div>
    </div>
  )
}
