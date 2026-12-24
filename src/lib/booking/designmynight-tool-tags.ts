import { DESIGNMYNIGHT_BOOKING_MODE } from '@/lib/designmynight'

export const CHECK_TABLE_AVAILABILITY_TAG = 'CHECK_TABLE_AVAILABILITY'
export const BOOK_TABLE_TAG = 'BOOK_TABLE'

export const DESIGNMYNIGHT_TOOL_TAGS = [CHECK_TABLE_AVAILABILITY_TAG, BOOK_TABLE_TAG] as const

export type DesignMyNightCheckTagParams = {
  type?: string
  numPeople: number
  date: string
  time: string
  /** Optional duration in minutes. Converted to hours for checkAvailability. */
  durationMinutes?: number
}

export type DesignMyNightBookTagParams = {
  firstName: string
  lastName: string
  email: string
  phone: string
  numPeople: number
  type?: string
  date: string
  time: string
  /** Optional duration in minutes, matching createBooking. */
  durationMinutes?: number
  notes?: string
  dietaryNotes?: string
}

export function isDesignMyNightBookingMode(mode: string | null | undefined): boolean {
  return (mode || '').trim() === DESIGNMYNIGHT_BOOKING_MODE
}

function extractTagPayload(text: string, tag: string): string | null {
  const marker = `[${tag}:`
  const startIdx = text.indexOf(marker)
  if (startIdx === -1) return null

  let depth = 1
  let inString = false
  let escape = false
  for (let i = startIdx + marker.length; i < text.length; i++) {
    const ch = text[i]
    if (escape) {
      escape = false
      continue
    }
    if (ch === '\\') {
      escape = true
      continue
    }
    if (ch === '"') {
      inString = !inString
      continue
    }
    if (!inString) {
      if (ch === '[' || ch === '{') depth++
      else if (ch === ']' || ch === '}') {
        depth--
        if (depth === 0) {
          return text.slice(startIdx + marker.length, i).trim()
        }
      }
    }
  }
  return text.slice(startIdx + marker.length).trim()
}

function asCleanString(value: unknown): string {
  if (typeof value === 'string') return value.trim().replace(/^['"]|['"]$/g, '')
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return null
}

function asOptionalMinutes(value: unknown): number | undefined {
  const parsed = asPositiveInt(value)
  return parsed ?? undefined
}

function parseJsonObject(payload: string): Record<string, unknown> | null {
  const trimmed = payload.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return null
  }
  return null
}

function splitCommaFields(payload: string): string[] {
  return payload
    .split(',')
    .map((part) => part.replace(/['"\]]/g, '').trim())
    .filter((part, index, all) => !(index === all.length - 1 && part === ''))
}

function omittedType(value: string | undefined): string | undefined {
  const trimmed = (value || '').trim()
  if (!trimmed || trimmed === '_' || trimmed.toLowerCase() === 'default') return undefined
  return trimmed
}

export function parseCheckTableAvailabilityTag(text: string): DesignMyNightCheckTagParams | null {
  const payload = extractTagPayload(text, CHECK_TABLE_AVAILABILITY_TAG)
  if (!payload) return null

  const json = parseJsonObject(payload)
  if (json) {
    const numPeople = asPositiveInt(json.numPeople ?? json.num_people)
    const date = asCleanString(json.date)
    const time = asCleanString(json.time)
    if (!numPeople || !date || !time) return null
    return {
      type: omittedType(asCleanString(json.type)),
      numPeople,
      date,
      time,
      durationMinutes: asOptionalMinutes(json.durationMinutes ?? json.duration_minutes),
    }
  }

  const parts = splitCommaFields(payload)
  if (parts.length < 4) return null
  const typeRaw = parts[0]
  const numPeople = asPositiveInt(parts[1])
  const date = parts[2]
  const time = parts[3]
  if (!numPeople || !date || !time) return null
  return {
    type: omittedType(typeRaw),
    numPeople,
    date,
    time,
    durationMinutes: asOptionalMinutes(parts[4]),
  }
}

export function parseBookTableTag(text: string): DesignMyNightBookTagParams | null {
  const payload = extractTagPayload(text, BOOK_TABLE_TAG)
  if (!payload) return null

  const json = parseJsonObject(payload)
  if (json) {
    const firstName = asCleanString(json.firstName ?? json.first_name)
    const lastName = asCleanString(json.lastName ?? json.last_name)
    const email = asCleanString(json.email)
    const phone = asCleanString(json.phone)
    const numPeople = asPositiveInt(json.numPeople ?? json.num_people)
    const date = asCleanString(json.date)
    const time = asCleanString(json.time)
    if (!firstName || !lastName || !email || !phone || !numPeople || !date || !time) return null
    return {
      firstName,
      lastName,
      email,
      phone,
      numPeople,
      type: omittedType(asCleanString(json.type)),
      date,
      time,
      durationMinutes: asOptionalMinutes(json.durationMinutes ?? json.duration_minutes),
      notes: asCleanString(json.notes) || undefined,
      dietaryNotes: asCleanString(json.dietaryNotes ?? json.dietary_notes) || undefined,
    }
  }

  const parts = splitCommaFields(payload)
  if (parts.length < 8) return null
  const numPeople = asPositiveInt(parts[4])
  if (!parts[0] || !parts[1] || !parts[2] || !parts[3] || !numPeople || !parts[6] || !parts[7]) {
    return null
  }
  return {
    firstName: parts[0],
    lastName: parts[1],
    email: parts[2],
    phone: parts[3],
    numPeople,
    type: omittedType(parts[5]),
    date: parts[6],
    time: parts[7],
    durationMinutes: asOptionalMinutes(parts[8]),
    notes: parts[9] || undefined,
    dietaryNotes: parts[10] || undefined,
  }
}

export function hasDesignMyNightToolTag(text: string): boolean {
  return (
    text.includes(`[${CHECK_TABLE_AVAILABILITY_TAG}`) || text.includes(`[${BOOK_TABLE_TAG}`)
  )
}
