import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { isEnquiryDetailsEmailEnabled } from '@/lib/email/tenant-email-toggles'
import { decideLeadNotification } from '@/lib/lead-notification/policy'
import { readConversationLeadState, recordLeadEmailSent } from '@/lib/lead-notification/conversation-state'
import type { LeadNotificationKind } from '@/lib/lead-notification/types'
import {
  loadConsolidatedLeadPreview,
  sendConsolidatedLeadEmail,
  type LeadNotificationParams,
} from '@/lib/lead-notifier'

function getSupabaseAdmin(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase admin environment variables are missing')
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export interface MaybeSendLeadEmailParams extends LeadNotificationParams {
  assistantText?: string
  userText?: string
  fullTranscript?: string
  callerNumber?: string | null
  /** When the caller already evaluated policy (e.g. tests) */
  forceKind?: LeadNotificationKind
}

export async function maybeSendBusinessLeadEmail(params: MaybeSendLeadEmailParams): Promise<boolean> {
  const {
    tenantId,
    chatbotId,
    conversationId,
    assistantText = '',
    userText = '',
    fullTranscript,
    callerNumber,
    forceKind,
    ...mailParams
  } = params

  const enquiryEmailOn = await isEnquiryDetailsEmailEnabled(tenantId)
  if (!enquiryEmailOn) {
    console.log(`[Lead Notifier] Enquiry details email is turned off for tenant ${tenantId}.`)
    return false
  }

  const supabaseAdmin = getSupabaseAdmin()

  const [{ data: tenant }, { data: conversation }, { data: integrations }] = await Promise.all([
    supabaseAdmin
      .from('tenants')
      .select('booking_mode, booking_url')
      .eq('id', tenantId)
      .maybeSingle(),
    supabaseAdmin
      .from('conversations')
      .select('configuration_json, caller_number, is_voice_call')
      .eq('id', conversationId)
      .maybeSingle(),
    supabaseAdmin
      .from('tenant_integrations')
      .select('provider, refresh_token')
      .eq('tenant_id', tenantId),
  ])

  const bookingMode = tenant?.booking_mode || 'single_calendar'
  const bookingUrl = tenant?.booking_url || ''
  const hasConnectedCalendar = (integrations || []).some(
    (row) =>
      (row.provider === 'google_calendar' || row.provider === 'microsoft_calendar')
      && Boolean(row.refresh_token),
  )

  const conversationState = readConversationLeadState(conversation?.configuration_json)
  const effectiveCaller = callerNumber ?? conversation?.caller_number ?? null

  const decision = decideLeadNotification({
    bookingMode,
    bookingUrl,
    hasConnectedCalendar,
    conversationState,
    assistantText,
    userText,
    callerNumber: effectiveCaller,
    fullTranscript,
  })

  const kind = forceKind || decision.kind

  if (!forceKind && !decision.shouldSend) {
    console.log(`[Lead Notifier] Skipping notification for ${conversationId}: ${decision.reason}`)
    return false
  }

  if (!kind) {
    return false
  }

  const preview = await loadConsolidatedLeadPreview({
    tenantId,
    chatbotId,
    conversationId,
    ...mailParams,
    notificationKind: kind,
    callerNumber: effectiveCaller,
  })

  const sent = await sendConsolidatedLeadEmail({
    tenantId,
    chatbotId,
    conversationId,
    ...mailParams,
    notificationKind: kind,
    callerNumber: effectiveCaller,
    draftPreview: preview,
    skipPolicyGate: true,
  })

  if (sent) {
    await recordLeadEmailSent(
      supabaseAdmin,
      conversationId,
      kind,
      preview.capturedEmail,
      preview.capturedPhone,
    )
  }

  return sent
}