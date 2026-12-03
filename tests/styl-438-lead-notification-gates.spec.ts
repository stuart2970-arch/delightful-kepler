import { test, expect } from '@playwright/test'
import path from 'path'
import dotenv from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { decideLeadNotification } from '../src/lib/lead-notification/policy'
import { isRealEmail, isRealPhone } from '../src/lib/lead-notification/contact-details'
import { buildPrimaryEnquirySnippet } from '../src/lib/lead-notification/snippet'
import { loadConsolidatedLeadPreview } from '../src/lib/lead-notifier'
import { recordLeadEmailSent, markDashboardCalendarBooked } from '../src/lib/lead-notification/conversation-state'

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true })

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

function adminClient() {
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

const base = {
  bookingUrl: 'https://fresha.example/book/salon',
  hasConnectedCalendar: true,
  conversationState: {},
}

test.describe('STYL-438 lead notification policy', () => {
  test('rule 1: dashboard calendar booking suppresses company email', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'single_calendar',
      conversationState: { dashboard_calendar_booked: true },
      assistantText: '[LEAD_INTENT: sam@salon.test]',
    })
    expect(decision.shouldSend).toBe(false)
    expect(decision.reason).toBe('dashboard_calendar_booking_completed')
  })

  test('calendar mode without connected integration does not suppress', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'single_calendar',
      hasConnectedCalendar: false,
      conversationState: { dashboard_calendar_booked: true },
      assistantText: '[LEAD_INTENT: sam@salon.test]',
    })
    expect(decision.shouldSend).toBe(true)
    expect(decision.kind).toBe('intent')
  })

  test('rule 2: intent email when contact is real', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'single_calendar',
      assistantText: 'Thanks, we will follow up. [LEAD_INTENT: sam@salon.test]',
    })
    expect(decision.shouldSend).toBe(true)
    expect(decision.kind).toBe('intent')
  })

  test('rule 3: no email without real contact', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'single_calendar',
      assistantText: 'No worries, have a lovely day.',
    })
    expect(decision.shouldSend).toBe(false)
  })

  test('rule 4: handoff email for external booking URL', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'external_platform',
      assistantText: `You can book here: ${base.bookingUrl} [LEAD_HANDOFF]`,
    })
    expect(decision.shouldSend).toBe(true)
    expect(decision.kind).toBe('handoff')
  })

  test('handoff plus contact is one handoff email (not separate intent)', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'external_platform',
      assistantText: `Book at ${base.bookingUrl} [LEAD_HANDOFF: sam@salon.test]`,
    })
    expect(decision.kind).toBe('handoff')
  })

  test('rule 5: callback requires phone', () => {
    expect(
      decideLeadNotification({
        ...base,
        bookingMode: 'walk_in_only',
        assistantText: '[LEAD_CALLBACK: 07700900123]',
      }).shouldSend,
    ).toBe(true)
    expect(
      decideLeadNotification({
        ...base,
        bookingMode: 'walk_in_only',
        assistantText: '[LEAD_CALLBACK: ]',
        userText: 'sam@salon.test only',
      }).shouldSend,
    ).toBe(false)
  })

  test('walk-in only: no intent emails', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'walk_in_only',
      assistantText: '[LEAD_INTENT: sam@salon.test]',
    })
    expect(decision.shouldSend).toBe(false)
    expect(decision.reason).toBe('walk_in_only_no_intent_emails')
  })

  test('PSTN caller ID is not treated as customer phone', () => {
    expect(isRealPhone('07700900123', ['07700900123'])).toBe(false)
  })

  test('placeholder email is rejected', () => {
    expect(isRealEmail('user@example.com')).toBe(false)
    expect(isRealEmail('Not provided yet')).toBe(false)
  })

  test('no duplicate emails per conversation', () => {
    const decision = decideLeadNotification({
      ...base,
      bookingMode: 'single_calendar',
      conversationState: { last_lead_email_kind: 'intent' },
      assistantText: '[LEAD_CALLBACK: 07700900456]',
    })
    expect(decision.shouldSend).toBe(false)
    expect(decision.reason).toBe('lead_email_already_sent')
  })

  test('voice snippet stays short while transcript is full', () => {
    const longTranscript = Array.from({ length: 40 }, (_, i) => `User: Line ${i} about services`).join('\n')
    const snippet = buildPrimaryEnquirySnippet({
      firstUserMessage: null,
      voiceTranscript: longTranscript,
      channelType: 'voice',
      isVoiceCall: true,
    })
    expect(snippet.length).toBeLessThan(300)
    expect(snippet).not.toContain('Line 39')
    expect(longTranscript.length).toBeGreaterThan(snippet.length)
  })

  test('plain text keeps transcript once (not duplicated in primary enquiry)', async () => {
    test.skip(!serviceRoleKey, 'local service role key required')

    const admin = adminClient()
    const suffix = `${Date.now()}`
    const voiceBody = Array.from({ length: 25 }, (_, i) => `User: Question ${i}`).join('\n')

    const { data: tenant } = await admin
      .from('tenants')
      .insert({ company_name: `Gate ${suffix}`, slug: `gate-${suffix}` })
      .select('id')
      .single()

    const { data: chatbot } = await admin
      .from('chatbots')
      .insert({
        tenant_id: tenant!.id,
        name: 'Gate Bot',
        configuration_json: { admin_email: `owner.${suffix}@example.test` },
      })
      .select('id')
      .single()

    const { data: conversation } = await admin
      .from('conversations')
      .insert({
        tenant_id: tenant!.id,
        chatbot_id: chatbot!.id,
        user_session_id: `voice-${suffix}`,
        is_voice_call: true,
        transcript: voiceBody,
      })
      .select('id')
      .single()

    try {
      const preview = await loadConsolidatedLeadPreview({
        tenantId: tenant!.id,
        chatbotId: chatbot!.id,
        conversationId: conversation!.id,
        channelType: 'voice',
        voiceTranscript: voiceBody,
      })

      const occurrences = preview.plainText.split(voiceBody).length - 1
      expect(occurrences).toBe(1)
      expect(preview.userIntentSnippet).not.toBe(voiceBody)
    } finally {
      await admin.from('conversations').delete().eq('id', conversation!.id)
      await admin.from('chatbots').delete().eq('id', chatbot!.id)
      await admin.from('tenants').delete().eq('id', tenant!.id)
    }
  })

  test('configuration_json persists lead email dedup state', async () => {
    test.skip(!serviceRoleKey, 'local service role key required')

    const admin = adminClient()
    const suffix = `${Date.now()}`

    const { data: tenant } = await admin
      .from('tenants')
      .insert({ company_name: `Dedup ${suffix}`, slug: `dedup-${suffix}` })
      .select('id')
      .single()

    const { data: chatbot } = await admin
      .from('chatbots')
      .insert({ tenant_id: tenant!.id, name: 'Dedup Bot', configuration_json: {} })
      .select('id')
      .single()

    const { data: conversation } = await admin
      .from('conversations')
      .insert({
        tenant_id: tenant!.id,
        chatbot_id: chatbot!.id,
        user_session_id: `dedup-${suffix}`,
      })
      .select('id, configuration_json')
      .single()

    try {
      await markDashboardCalendarBooked(admin, conversation!.id)
      await recordLeadEmailSent(admin, conversation!.id, 'handoff', 'a@b.test', '07700900111')

      const { data: refreshed } = await admin
        .from('conversations')
        .select('configuration_json')
        .eq('id', conversation!.id)
        .single()

      expect(refreshed?.configuration_json?.dashboard_calendar_booked).toBe(true)
      expect(refreshed?.configuration_json?.last_lead_email_kind).toBe('handoff')
    } finally {
      await admin.from('conversations').delete().eq('id', conversation!.id)
      await admin.from('chatbots').delete().eq('id', chatbot!.id)
      await admin.from('tenants').delete().eq('id', tenant!.id)
    }
  })
})