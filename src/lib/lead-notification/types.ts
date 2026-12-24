export type LeadNotificationKind = 'intent' | 'handoff' | 'callback'

export type TenantBookingMode =
  | 'walk_in_only'
  | 'single_calendar'
  | 'multi_calendar'
  | 'external_platform'
  | 'designmynight'
  | string

export interface ConversationLeadState {
  dashboard_calendar_booked?: boolean
  last_lead_email_kind?: LeadNotificationKind
  last_lead_notification_at?: string
  captured_email?: string | null
  captured_phone?: string | null
}