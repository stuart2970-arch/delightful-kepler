import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { localTimeToUtc } from '@/lib/calendar/availability'
import { APPOINTMENT_STATUS_BOOKED } from '@/lib/booking/appointment-status'
import {
  parseBookTableTag,
  parseCheckTableAvailabilityTag,
  type DesignMyNightBookTagParams,
  type DesignMyNightCheckTagParams,
} from '@/lib/booking/designmynight-tool-tags'
import {
  DESIGNMYNIGHT_REFERENCE_COLUMN,
  DesignMyNightError,
  createDesignMyNightClientForTenant,
  isDesignMyNightError,
  loadDesignMyNightPublicStatus,
  type DesignMyNightAvailabilityResult,
  type DesignMyNightClient,
  type DesignMyNightConfigDeps,
  type DesignMyNightConnection,
  type DesignMyNightCreateBookingResult,
  type DesignMyNightFieldSuggestedValue,
  type DesignMyNightPublicStatus,
} from '@/lib/designmynight'

export type DesignMyNightFlowDeps = DesignMyNightConfigDeps & {
  fetch?: typeof fetch
  timeoutMs?: number
  appointments?: Pick<SupabaseClient, 'from'>
  now?: () => Date
}

export type DesignMyNightCustomerKind =
  | 'available'
  | 'enquire'
  | 'handoff'
  | 'reject'
  | 'booked'
  | 'enquiry_submitted'
  | 'error'

export type DesignMyNightFlowResult = {
  handled: boolean
  booked: boolean
  kind: DesignMyNightCustomerKind | 'none'
  customerText: string
  reference: string | null
  handoffUrl: string | null
}

const DEFAULT_DURATION_MINUTES = 90

function getAppointmentsStore(deps?: DesignMyNightFlowDeps): Pick<SupabaseClient, 'from'> {
  if (deps?.appointments) return deps.appointments
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) {
    throw new DesignMyNightError('config', 'Supabase service role is not configured')
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export async function loadEnabledDesignMyNightStatus(
  tenantId: string,
  deps?: DesignMyNightConfigDeps,
): Promise<DesignMyNightPublicStatus | null> {
  const status = await loadDesignMyNightPublicStatus(tenantId, deps)
  if (!status?.enabled || !status.hasCredentials || !status.venueId) return null
  return status
}

export function minutesToAvailabilityHours(durationMinutes?: number): number | undefined {
  if (durationMinutes == null || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return undefined
  }
  return durationMinutes / 60
}

function resolveType(explicit: string | undefined, connection: DesignMyNightConnection): string | undefined {
  const trimmed = explicit?.trim()
  if (trimmed) return trimmed
  return connection.defaultBookingType?.trim() || undefined
}

function formatDateForCustomer(date: string, time: string): string {
  return `${date} at ${time}`
}

function suggestedMessages(values: DesignMyNightFieldSuggestedValue[] | undefined): string[] {
  if (!values?.length) return []
  const lines: string[] = []
  for (const item of values) {
    if (item.message?.trim()) {
      lines.push(item.message.trim())
      continue
    }
    if (item.value == null || item.value === '') continue
    if (typeof item.value === 'string' || typeof item.value === 'number') {
      lines.push(String(item.value))
    }
  }
  return uniqueKeepOrder(lines)
}

function uniqueKeepOrder(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function formatSuggestions(result: DesignMyNightAvailabilityResult): string {
  const time = suggestedMessages(result.validation.time?.suggestedValues)
  const people = suggestedMessages(result.validation.numPeople?.suggestedValues)
  const date = suggestedMessages(result.validation.date?.suggestedValues)
  const duration = suggestedMessages(result.validation.duration?.suggestedValues)
  const parts: string[] = []
  if (time.length) parts.push(`other times: ${time.join(', ')}`)
  if (people.length) parts.push(`other party sizes: ${people.join(', ')}`)
  if (date.length) parts.push(`other dates: ${date.join(', ')}`)
  if (duration.length) parts.push(`other sitting lengths: ${duration.join(', ')}`)
  if (!parts.length) return ''
  return ` Suggested alternatives — ${parts.join('; ')}.`
}

function fallbackHandoffUrl(
  resultUrl: string | null | undefined,
  bookingUrl: string | null | undefined,
): string | null {
  const fromApi = resultUrl?.trim()
  if (fromApi) return fromApi
  const fromVenue = bookingUrl?.trim()
  return fromVenue || null
}

function handoffMessage(handoffUrl: string | null, depositRequired: boolean): string {
  const reason = depositRequired
    ? 'This table needs a deposit or pre-order on DesignMyNight, which I cannot take here.'
    : 'This table has to be finished on DesignMyNight, which I cannot complete here.'
  if (handoffUrl) {
    return `${reason} Please complete your booking here: ${handoffUrl}`
  }
  return `${reason} Please use the venue's booking page to finish it. I cannot take payment on this chat.`
}

function availabilityCustomerText(
  result: DesignMyNightAvailabilityResult,
  params: DesignMyNightCheckTagParams,
  bookingUrl: string | null | undefined,
): { kind: DesignMyNightCustomerKind; customerText: string; handoffUrl: string | null } {
  const when = formatDateForCustomer(params.date, params.time)
  const party = `${params.numPeople} ${params.numPeople === 1 ? 'guest' : 'guests'}`
  const handoffUrl = fallbackHandoffUrl(result.handoffUrl, bookingUrl)

  if (result.depositRequired || result.handoffRequired) {
    return {
      kind: 'handoff',
      customerText: handoffMessage(handoffUrl, result.depositRequired),
      handoffUrl,
    }
  }

  if (result.outcome === 'enquire' || result.outcome === 'may_enquire') {
    return {
      kind: 'enquire',
      customerText: `That table for ${party} on ${when} can be requested as an enquiry only — it is not confirmed until the venue accepts it. Would you like me to send the enquiry?`,
      handoffUrl: null,
    }
  }

  if (result.outcome === 'reject' || !result.valid) {
    const suggestions = formatSuggestions(result)
    return {
      kind: 'reject',
      customerText: `I'm sorry, that table for ${party} on ${when} is not available.${suggestions} Would another time or party size work?`,
      handoffUrl: null,
    }
  }

  return {
    kind: 'available',
    customerText: `Good news — a table for ${party} is available on ${when}. Shall I book that for you?`,
    handoffUrl: null,
  }
}

export function designMyNightErrorCustomerText(error: unknown, bookingUrl?: string | null): string {
  const fallbackLink = bookingUrl?.trim()
    ? ` You can also try the venue booking page: ${bookingUrl.trim()}`
    : ''
  if (isDesignMyNightError(error)) {
    if (error.code === 'rate_limit') {
      return `The venue booking system is busy just now (too many requests). Please try again in a little while.${fallbackLink}`
    }
    if (error.code === 'timeout' || error.code === 'network') {
      return `I could not reach the venue booking system just now. Please try again shortly.${fallbackLink}`
    }
    if (error.code === 'auth') {
      return `Table booking is not available through this assistant at the moment. I can take your details for the team, or you can use the venue booking page.${fallbackLink}`
    }
    if (error.code === 'config') {
      return `Table booking is not connected for this venue yet. I can take your name, email and party details and our team will follow up.${fallbackLink}`
    }
    if (error.code === 'validation' || error.code === 'not_found') {
      return `The venue could not take that booking as requested. Please try a different time or party size.${fallbackLink}`
    }
  }
  return `I could not complete that table booking just now. Please try again shortly.${fallbackLink}`
}

async function withClient(
  tenantId: string,
  deps: DesignMyNightFlowDeps | undefined,
  run: (client: DesignMyNightClient, connection: DesignMyNightConnection) => Promise<DesignMyNightFlowResult>,
  bookingUrl?: string | null,
): Promise<DesignMyNightFlowResult> {
  try {
    const { client, connection } = await createDesignMyNightClientForTenant(tenantId, {
      db: deps?.db,
      now: deps?.now,
      fetch: deps?.fetch,
      timeoutMs: deps?.timeoutMs,
    })
    return await run(client, connection)
  } catch (error) {
    return {
      handled: true,
      booked: false,
      kind: 'error',
      customerText: designMyNightErrorCustomerText(error, bookingUrl),
      reference: null,
      handoffUrl: null,
    }
  }
}

function slotBounds(
  date: string,
  time: string,
  durationMinutes: number | undefined,
  timezone: string,
): { start: Date; end: Date } {
  const start = localTimeToUtc(date, time, timezone)
  const minutes = durationMinutes && durationMinutes > 0 ? durationMinutes : DEFAULT_DURATION_MINUTES
  const end = new Date(start.getTime() + minutes * 60 * 1000)
  return { start, end }
}

async function persistDesignMyNightAppointment(args: {
  tenantId: string
  customerName: string
  customerEmail: string
  customerPhone: string
  start: Date
  end: Date
  reference: string
  store: Pick<SupabaseClient, 'from'>
}): Promise<void> {
  const email = args.customerEmail.trim().toLowerCase()
  const { data: existing } = await args.store
    .from('appointments')
    .select('id')
    .eq('tenant_id', args.tenantId)
    .eq(DESIGNMYNIGHT_REFERENCE_COLUMN, args.reference)
    .maybeSingle()
  if (existing?.id) return

  const { error } = await args.store.from('appointments').insert({
    tenant_id: args.tenantId,
    staff_id: null,
    service_id: null,
    customer_name: args.customerName,
    customer_email: email,
    customer_phone: args.customerPhone,
    start_time: args.start.toISOString(),
    end_time: args.end.toISOString(),
    status: APPOINTMENT_STATUS_BOOKED,
    [DESIGNMYNIGHT_REFERENCE_COLUMN]: args.reference,
  })
  if (error) {
    const code = (error as { code?: string }).code
    if (code === '23505') return
    throw new DesignMyNightError('config', 'Failed to persist DesignMyNight booking locally', {
      cause: error,
    })
  }
}

export async function checkDesignMyNightAvailability(
  tenantId: string,
  params: DesignMyNightCheckTagParams,
  options?: { bookingUrl?: string | null; deps?: DesignMyNightFlowDeps },
): Promise<DesignMyNightFlowResult> {
  return withClient(
    tenantId,
    options?.deps,
    async (client, connection) => {
      const type = resolveType(params.type, connection)
      const result = await client.checkAvailability(connection.venueId, {
        type,
        numPeople: params.numPeople,
        date: params.date,
        time: params.time,
        duration: minutesToAvailabilityHours(params.durationMinutes),
      })
      const customer = availabilityCustomerText(result, params, options?.bookingUrl)
      return {
        handled: true,
        booked: false,
        kind: customer.kind,
        customerText: customer.customerText,
        reference: null,
        handoffUrl: customer.handoffUrl,
      }
    },
    options?.bookingUrl,
  )
}

function createdReference(created: DesignMyNightCreateBookingResult): string | null {
  const raw = created.booking.reference?.trim() || null
  return raw
}

export async function bookDesignMyNightTable(
  tenantId: string,
  params: DesignMyNightBookTagParams,
  options?: { bookingUrl?: string | null; timezone?: string; deps?: DesignMyNightFlowDeps },
): Promise<DesignMyNightFlowResult> {
  const timezone = options?.timezone || 'Europe/London'
  return withClient(
    tenantId,
    options?.deps,
    async (client, connection) => {
      const type = resolveType(params.type, connection)
      if (!type) {
        return {
          handled: true,
          booked: false,
          kind: 'error',
          customerText:
            'I need a booking type for this venue before I can complete that. Which sitting or booking type would you like?',
          reference: null,
          handoffUrl: null,
        }
      }

      const availability = await client.checkAvailability(connection.venueId, {
        type,
        numPeople: params.numPeople,
        date: params.date,
        time: params.time,
        duration: minutesToAvailabilityHours(params.durationMinutes),
      })
      const when = formatDateForCustomer(params.date, params.time)
      const party = `${params.numPeople} ${params.numPeople === 1 ? 'guest' : 'guests'}`
      const handoffUrl = fallbackHandoffUrl(availability.handoffUrl, options?.bookingUrl)

      if (availability.depositRequired || availability.handoffRequired) {
        return {
          handled: true,
          booked: false,
          kind: 'handoff',
          customerText: handoffMessage(handoffUrl, availability.depositRequired),
          reference: null,
          handoffUrl,
        }
      }

      if (availability.outcome === 'reject' || !availability.valid) {
        const suggestions = formatSuggestions(availability)
        return {
          handled: true,
          booked: false,
          kind: 'reject',
          customerText: `I'm sorry, that table for ${party} on ${when} is no longer available.${suggestions} Would another time work?`,
          reference: null,
          handoffUrl: null,
        }
      }

      const isEnquiry = availability.outcome === 'enquire' || availability.outcome === 'may_enquire'
      const created = await client.createBooking({
        venueId: connection.venueId,
        firstName: params.firstName,
        lastName: params.lastName,
        email: params.email,
        phone: params.phone,
        numPeople: params.numPeople,
        type,
        date: params.date,
        time: params.time,
        duration: params.durationMinutes,
        notes: params.notes,
        dietaryNotes: params.dietaryNotes,
      })

      const createHandoffUrl = fallbackHandoffUrl(created.handoffUrl, options?.bookingUrl)
      if (created.handoffRequired) {
        return {
          handled: true,
          booked: false,
          kind: 'handoff',
          customerText: handoffMessage(createHandoffUrl, true),
          reference: createdReference(created),
          handoffUrl: createHandoffUrl,
        }
      }

      const reference = createdReference(created)
      if (reference) {
        const { start, end } = slotBounds(params.date, params.time, params.durationMinutes, timezone)
        await persistDesignMyNightAppointment({
          tenantId,
          customerName: `${params.firstName} ${params.lastName}`.trim(),
          customerEmail: params.email,
          customerPhone: params.phone,
          start,
          end,
          reference,
          store: getAppointmentsStore(options?.deps),
        })
      }

      if (isEnquiry) {
        const refLine = reference ? ` Your enquiry reference is ${reference}.` : ''
        return {
          handled: true,
          booked: false,
          kind: 'enquiry_submitted',
          customerText: `I have sent an enquiry for ${party} on ${when} — this is not confirmed yet. The venue will confirm if they can take you.${refLine}`,
          reference,
          handoffUrl: null,
        }
      }

      const refLine = reference ? ` Your reference is ${reference}.` : ''
      return {
        handled: true,
        booked: true,
        kind: 'booked',
        customerText: `You are booked for ${party} on ${when}.${refLine} A confirmation is on its way to ${params.email}.`,
        reference,
        handoffUrl: null,
      }
    },
    options?.bookingUrl,
  )
}

export type DispatchDesignMyNightToolsParams = {
  tenantId: string
  rawText: string
  bookingUrl?: string | null
  timezone?: string
  defaultPhone?: string
  deps?: DesignMyNightFlowDeps
}

/**
 * Runs DesignMyNight table availability or booking when the model emitted a tool tag.
 * Returns handled:false when the reply has no DesignMyNight tags.
 */
export async function dispatchDesignMyNightTools(
  params: DispatchDesignMyNightToolsParams,
): Promise<DesignMyNightFlowResult> {
  const check = parseCheckTableAvailabilityTag(params.rawText)
  if (check) {
    return checkDesignMyNightAvailability(params.tenantId, check, {
      bookingUrl: params.bookingUrl,
      deps: params.deps,
    })
  }

  const book = parseBookTableTag(params.rawText)
  if (book) {
    const phone = book.phone || params.defaultPhone || ''
    return bookDesignMyNightTable(
      params.tenantId,
      { ...book, phone },
      {
        bookingUrl: params.bookingUrl,
        timezone: params.timezone,
        deps: params.deps,
      },
    )
  }

  return {
    handled: false,
    booked: false,
    kind: 'none',
    customerText: '',
    reference: null,
    handoffUrl: null,
  }
}
