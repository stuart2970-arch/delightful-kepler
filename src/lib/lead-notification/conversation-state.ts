import type { SupabaseClient } from '@supabase/supabase-js'
import type { ConversationLeadState, LeadNotificationKind } from '@/lib/lead-notification/types'

export function readConversationLeadState(configurationJson: unknown): ConversationLeadState {
  if (!configurationJson || typeof configurationJson !== 'object') return {}
  return configurationJson as ConversationLeadState
}

export async function markDashboardCalendarBooked(
  supabase: SupabaseClient,
  conversationId: string,
): Promise<void> {
  const { data: row } = await supabase
    .from('conversations')
    .select('configuration_json')
    .eq('id', conversationId)
    .maybeSingle()

  const prev = readConversationLeadState(row?.configuration_json)
  const next = {
    ...prev,
    dashboard_calendar_booked: true,
    dashboard_calendar_booked_at: new Date().toISOString(),
  }

  const { error } = await supabase
    .from('conversations')
    .update({
      configuration_json: next,
      resulted_in_booking: true,
    })
    .eq('id', conversationId)

  if (error) {
    console.warn('[Lead Notification] Failed to mark dashboard calendar booking:', error.message)
  }
}

export async function recordLeadEmailSent(
  supabase: SupabaseClient,
  conversationId: string,
  kind: LeadNotificationKind,
  capturedEmail: string | null,
  capturedPhone: string | null,
): Promise<void> {
  const { data: row } = await supabase
    .from('conversations')
    .select('configuration_json')
    .eq('id', conversationId)
    .maybeSingle()

  const prev = readConversationLeadState(row?.configuration_json)
  const next = {
    ...prev,
    last_lead_email_kind: kind,
    last_lead_notification_at: new Date().toISOString(),
    captured_email: capturedEmail,
    captured_phone: capturedPhone,
  }

  const { error } = await supabase
    .from('conversations')
    .update({ configuration_json: next })
    .eq('id', conversationId)

  if (error) {
    console.warn('[Lead Notification] Failed to persist lead email state:', error.message)
  }
}