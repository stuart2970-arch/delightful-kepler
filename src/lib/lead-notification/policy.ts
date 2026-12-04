import { extractContactsFromText, isRealEmail, isRealPhone } from '@/lib/lead-notification/contact-details'
import { parseLeadTags, resolveLeadKindFromTags, transcriptContainsBookingUrl } from '@/lib/lead-notification/tags'
import type { ConversationLeadState, LeadNotificationKind, TenantBookingMode } from '@/lib/lead-notification/types'

export interface LeadNotificationDecisionInput {
  bookingMode: TenantBookingMode
  bookingUrl: string
  hasConnectedCalendar: boolean
  conversationState: ConversationLeadState
  assistantText: string
  userText?: string
  callerNumber?: string | null
  /** When set (e.g. voice end-of-call), used for handoff detection and contact extraction */
  fullTranscript?: string
}

export interface LeadNotificationDecision {
  shouldSend: boolean
  kind: LeadNotificationKind | null
  reason: string
}

function calendarBookingMode(mode: TenantBookingMode): boolean {
  return mode === 'single_calendar' || mode === 'multi_calendar'
}

export function decideLeadNotification(input: LeadNotificationDecisionInput): LeadNotificationDecision {
  const {
    bookingMode,
    bookingUrl,
    hasConnectedCalendar,
    conversationState,
    assistantText,
    userText = '',
    callerNumber,
    fullTranscript,
  } = input

  const combined = [assistantText, userText, fullTranscript || ''].filter(Boolean).join('\n')
  const parsed = parseLeadTags(combined)
  let kind = resolveLeadKindFromTags(parsed)

  const handoffByUrl =
    bookingMode === 'external_platform'
    && Boolean(bookingUrl.trim())
    && transcriptContainsBookingUrl(combined, bookingUrl)

  if (!kind && handoffByUrl) {
    kind = 'handoff'
  }

  if (conversationState.last_lead_email_kind) {
    return { shouldSend: false, kind: null, reason: 'lead_email_already_sent' }
  }

  if (
    conversationState.dashboard_calendar_booked
    && calendarBookingMode(bookingMode)
    && hasConnectedCalendar
  ) {
    return { shouldSend: false, kind: null, reason: 'dashboard_calendar_booking_completed' }
  }

  if (!kind) {
    return { shouldSend: false, kind: null, reason: 'no_qualifying_event' }
  }

  const excludePhones = callerNumber ? [callerNumber] : undefined
  const tagContactPayload = parsed.handoffContact || parsed.intentContact || parsed.legacyCaptured || parsed.callbackPhone || ''
  const contacts = extractContactsFromText(`${tagContactPayload}\n${combined}`, { excludePhones })

  if (kind === 'handoff') {
    return { shouldSend: true, kind: 'handoff', reason: 'external_booking_handoff' }
  }

  if (kind === 'callback') {
    const callbackFromTag = parsed.callbackPhone || ''
    const callbackPhone = isRealPhone(callbackFromTag, excludePhones)
      ? callbackFromTag.trim()
      : contacts.realPhone
    if (!callbackPhone) {
      return { shouldSend: false, kind: null, reason: 'callback_missing_real_phone' }
    }
    return { shouldSend: true, kind: 'callback', reason: 'callback_with_phone' }
  }

  if (kind === 'intent') {
    if (bookingMode === 'walk_in_only') {
      return { shouldSend: false, kind: null, reason: 'walk_in_only_no_intent_emails' }
    }
    const hasEmail = Boolean(contacts.realEmail) || (tagContactPayload && isRealEmail(tagContactPayload))
    const hasPhone = Boolean(contacts.realPhone)
      || (tagContactPayload && isRealPhone(tagContactPayload, excludePhones))
    if (!hasEmail && !hasPhone) {
      return { shouldSend: false, kind: null, reason: 'no_real_contact_details' }
    }
    return { shouldSend: true, kind: 'intent', reason: 'service_intent_with_contact' }
  }

  return { shouldSend: false, kind: null, reason: 'no_qualifying_event' }
}