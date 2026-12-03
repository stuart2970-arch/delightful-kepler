import type { LeadNotificationKind } from '@/lib/lead-notification/types'

export interface ParsedLeadTags {
  intentContact: string | null
  handoff: boolean
  handoffContact: string | null
  callbackPhone: string | null
  legacyCaptured: string | null
}

const INTENT_RE = /\[LEAD_INTENT:\s*(.+?)\]/i
const HANDOFF_RE = /\[LEAD_HANDOFF:?\s*(.*?)\]/i
const CALLBACK_RE = /\[LEAD_CALLBACK:\s*(.+?)\]/i
const LEGACY_RE = /\[LEAD_CAPTURED:\s*(.+?)\]/i

export function parseLeadTags(text: string): ParsedLeadTags {
  const intentMatch = text.match(INTENT_RE)
  const handoffMatch = text.match(HANDOFF_RE)
  const callbackMatch = text.match(CALLBACK_RE)
  const legacyMatch = text.match(LEGACY_RE)

  return {
    intentContact: intentMatch?.[1]?.trim() || null,
    handoff: Boolean(handoffMatch),
    handoffContact: handoffMatch?.[1]?.trim() || null,
    callbackPhone: callbackMatch?.[1]?.trim() || null,
    legacyCaptured: legacyMatch?.[1]?.trim() || null,
  }
}

export function stripLeadTags(text: string, options?: { trim?: boolean }): string {
  const shouldTrim = options?.trim ?? true
  let result = text
    .replace(/\[LEAD_INTENT:[\s\S]*?\]/gi, '')
    .replace(/\[LEAD_HANDOFF:?\s*[\s\S]*?\]/gi, '')
    .replace(/\[LEAD_CALLBACK:[\s\S]*?\]/gi, '')
    .replace(/\[LEAD_CAPTURED:[\s\S]*?\]/gi, '')
  if (shouldTrim) {
    result = result.trim()
  }
  return result
}

export function transcriptContainsBookingUrl(transcript: string, bookingUrl: string): boolean {
  const url = bookingUrl.trim()
  if (!url) return false
  const lower = transcript.toLowerCase()
  const variants = new Set<string>([
    url.toLowerCase(),
    url.toLowerCase().replace(/\/$/, ''),
    url.toLowerCase().replace(/^https?:\/\//, ''),
    url.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, ''),
  ])
  for (const variant of variants) {
    if (variant && lower.includes(variant)) return true
  }
  return false
}

export function resolveLeadKindFromTags(parsed: ParsedLeadTags): LeadNotificationKind | null {
  if (parsed.handoff) return 'handoff'
  if (parsed.callbackPhone) return 'callback'
  if (parsed.intentContact || parsed.legacyCaptured) return 'intent'
  return null
}