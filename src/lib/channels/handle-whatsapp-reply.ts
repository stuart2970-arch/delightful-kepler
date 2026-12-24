import type { SupabaseClient } from '@supabase/supabase-js';
import { embed } from 'ai';
import { google } from '@ai-sdk/google';
import { resolveMockModelReply } from '@/lib/env/allow-mock-reply';
import { stripCustomerFacingTags } from '@/lib/chat/strip-customer-facing-tags';
import { stripLeadTags } from '@/lib/lead-notification/tags';
import { maybeSendBusinessLeadEmail } from '@/lib/lead-notification/send';
import { markDashboardCalendarBooked } from '@/lib/lead-notification/conversation-state';
import { runWhatsAppAssistantTurn } from '@/lib/channels/whatsapp-run-turn';
import { dispatchWhatsAppCustomerReply } from '@/lib/channels/whatsapp-dispatch';
import { isWithinWhatsAppCustomerServiceWindow } from '@/lib/channels/whatsapp-session-window';
import { markWhatsAppMessageAsRead } from '@/lib/meta';
import { recordOutboundWhatsAppAiUsage } from '@/lib/whatsapp/whatsapp-allowance';
import { loadEnabledDesignMyNightStatus } from '@/lib/booking/designmynight-flow';
import { isDesignMyNightBookingMode } from '@/lib/booking/designmynight-tool-tags';

const RESERVED_CHATBOT_ID = '00000000-0000-0000-0000-000000000000';

export type HandleWhatsAppReplyParams = {
  supabaseAdmin: SupabaseClient;
  tenantId: string;
  phoneNumberId: string;
  senderPhone: string;
  senderName: string;
  incomingText: string;
  messageId?: string;
  accessToken?: string;
  contactId?: string | null;
  lastInboundAt: Date;
  mockModelReply?: unknown;
  mockPass2Reply?: unknown;
};

function parseChatbotRules(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((rule) => String(rule).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split('\n').map((rule) => rule.trim()).filter(Boolean);
  }
  return [];
}

async function resolveTenantChatbot(
  supabase: SupabaseClient,
  tenantId: string,
  phoneNumberId: string,
) {
  const { data: matchedBot } = await supabase
    .from('chatbots')
    .select('id, name, configuration_json, tenant_id, whatsapp_phone_number_id')
    .eq('tenant_id', tenantId)
    .eq('whatsapp_phone_number_id', phoneNumberId)
    .neq('id', RESERVED_CHATBOT_ID)
    .limit(1)
    .maybeSingle();

  if (matchedBot) return matchedBot;

  const { data: jsonBot } = await supabase
    .from('chatbots')
    .select('id, name, configuration_json, tenant_id, whatsapp_phone_number_id')
    .eq('tenant_id', tenantId)
    .eq('configuration_json->>whatsapp_phone_number_id', phoneNumberId)
    .neq('id', RESERVED_CHATBOT_ID)
    .limit(1)
    .maybeSingle();

  if (jsonBot) return jsonBot;

  const { data: tenantBot } = await supabase
    .from('chatbots')
    .select('id, name, configuration_json, tenant_id, whatsapp_phone_number_id')
    .eq('tenant_id', tenantId)
    .neq('id', RESERVED_CHATBOT_ID)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  return tenantBot;
}

async function ensureWhatsAppConversation(
  supabase: SupabaseClient,
  tenantId: string,
  chatbotId: string,
  senderPhone: string,
) {
  const digits = senderPhone.replace(/[^\d+]/g, '') || 'unknown';
  const userSessionId = `wa_${digits}`;

  const { data: existingConv } = await supabase
    .from('conversations')
    .select('id')
    .eq('chatbot_id', chatbotId)
    .eq('tenant_id', tenantId)
    .eq('user_session_id', userSessionId)
    .maybeSingle();

  if (existingConv?.id) return existingConv.id as string;

  const { data: newConv } = await supabase
    .from('conversations')
    .insert({
      chatbot_id: chatbotId,
      tenant_id: tenantId,
      user_session_id: userSessionId,
    })
    .select('id')
    .single();

  return (newConv?.id as string | undefined) || null;
}

/**
 * WhatsApp AI reply using the same booking tools, knowledge, hours, and persona
 * as web chat / SMS. Does not resolve tenants: the caller must already have a
 * matched WhatsApp account. Never falls back to another business's chatbot.
 */
export async function handleWhatsAppAssistantReply(
  params: HandleWhatsAppReplyParams,
): Promise<{ replied: boolean; replyText?: string; mode?: 'text' | 'template' }> {
  const {
    supabaseAdmin,
    tenantId,
    phoneNumberId,
    senderPhone,
    senderName,
    incomingText,
    messageId,
    accessToken,
    contactId,
    lastInboundAt,
  } = params;

  const { data: tenant } = await supabaseAdmin
    .from('tenants')
    .select(
      'id, company_name, rwg_business_name, booking_mode, booking_url, general_operating_hours, is_24_7',
    )
    .eq('id', tenantId)
    .maybeSingle();

  if (!tenant) {
    console.warn('[WhatsApp Reply] Tenant row missing for matched account', { tenantId });
    return { replied: false };
  }

  const chatbot = await resolveTenantChatbot(supabaseAdmin, tenantId, phoneNumberId);
  if (!chatbot) {
    console.warn('[WhatsApp Reply] No chatbot for matched tenant', { tenantId });
    return { replied: false };
  }

  const chatbotId = chatbot.id as string;
  const configData = (chatbot.configuration_json || {}) as Record<string, unknown>;
  const timezone = (configData.timezone as string) || 'Europe/London';
  const agentName =
    ((configData.agent_name as string) || (chatbot.name as string) || 'AI Assistant').trim();
  const agentRole = ((configData.agent_role as string) || 'AI Assistant').trim();
  const businessName =
    (configData.businessName as string)?.trim() ||
    (tenant.company_name as string)?.trim() ||
    (tenant.rwg_business_name as string)?.trim() ||
    agentName;

  if (accessToken && phoneNumberId && messageId) {
    markWhatsAppMessageAsRead(phoneNumberId, messageId, accessToken).catch(() => {});
  }

  const conversationId = await ensureWhatsAppConversation(
    supabaseAdmin,
    tenantId,
    chatbotId,
    senderPhone,
  );

  if (conversationId) {
    await supabaseAdmin.from('messages').insert({
      conversation_id: conversationId,
      tenant_id: tenantId,
      sender_type: 'user',
      text_content: incomingText,
    });
  }

  const insideWindow = isWithinWhatsAppCustomerServiceWindow(lastInboundAt);

  const [servicesRes, staffRes, integrationsRes] = await Promise.all([
    supabaseAdmin
      .from('services')
      .select('id, name, duration_minutes, price, staff_services(staff_id)')
      .eq('tenant_id', tenantId)
      .or(`chatbot_id.eq.${chatbotId},chatbot_id.is.null`),
    supabaseAdmin
      .from('staff')
      .select('id, name, google_calendar_id, working_days')
      .eq('tenant_id', tenantId)
      .or(`chatbot_id.eq.${chatbotId},chatbot_id.is.null`),
    supabaseAdmin.from('tenant_integrations').select('provider, refresh_token').eq('tenant_id', tenantId),
  ]);

  const configuredServices = servicesRes.data || [];
  const configuredStaff = staffRes.data || [];
  const bookingMode = (tenant.booking_mode as string) || 'single_calendar';
  const bookingUrl = (tenant.booking_url as string) || '';
  const hasConnectedCalendar = (integrationsRes.data || []).some(
    (row) =>
      (row.provider === 'google_calendar' || row.provider === 'microsoft_calendar') &&
      Boolean(row.refresh_token),
  );
  const dmnStatus = isDesignMyNightBookingMode(bookingMode)
    ? await loadEnabledDesignMyNightStatus(tenantId)
    : null;
  const hasCalendarBooking =
    (bookingMode === 'single_calendar' || bookingMode === 'multi_calendar') &&
    configuredServices.length > 0 &&
    configuredStaff.length > 0 &&
    hasConnectedCalendar;
  const hasBookingCapabilities = hasCalendarBooking || Boolean(dmnStatus);

  let replyText = `Hi ${senderName}! Thanks for reaching out to ${businessName}. How can I help you today?`;
  let booked = false;
  let rawModelText = '';

  if (insideWindow) {
    let knowledgeContext = '';
    try {
      const { embedding } = await embed({
        model: google.textEmbeddingModel('gemini-embedding-001'),
        value: incomingText,
      });
      const { data: chunks } = await supabaseAdmin.rpc('match_documents', {
        query_embedding: embedding,
        match_threshold: 0.25,
        match_count: 6,
        targeting_tenant_id: tenantId,
        targeting_chatbot_id: chatbotId,
      });
      if (chunks?.length) {
        knowledgeContext = chunks.map((c: { content: string }) => c.content).join('\n');
      }
    } catch (embedErr: unknown) {
      const message = embedErr instanceof Error ? embedErr.message : String(embedErr);
      console.warn('[WhatsApp Reply] RAG search fallback:', message);
      const { data: fallbackChunks } = await supabaseAdmin
        .from('document_chunks')
        .select('content')
        .eq('chatbot_id', chatbotId)
        .limit(6);
      if (fallbackChunks) {
        knowledgeContext = fallbackChunks.map((c: { content: string }) => c.content).join('\n');
      }
    }

    let history: { role: 'user' | 'assistant'; content: string }[] = [];
    if (conversationId) {
      const { data: historyRows } = await supabaseAdmin
        .from('messages')
        .select('sender_type, text_content')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: false })
        .limit(10);

      history = (historyRows || [])
        .slice()
        .reverse()
        .map((row) => ({
          role: row.sender_type === 'user' ? ('user' as const) : ('assistant' as const),
          content: row.text_content || '',
        }))
        .filter((row) => row.content.trim().length > 0);
    }

    const turn = await runWhatsAppAssistantTurn({
      promptContext: {
        agentName,
        agentRole,
        businessName,
        senderPhone,
        timezone,
        bookingMode,
        bookingUrl,
        servicesContext: JSON.stringify(configuredServices),
        staffContext: JSON.stringify(configuredStaff),
        knowledgeContext,
        chatbotRules: parseChatbotRules(configData.chatbot_rules),
        generalOperatingHours: tenant.general_operating_hours,
        is24_7: tenant.is_24_7 === true,
        designMyNightEnabled: Boolean(dmnStatus),
        defaultBookingType: dmnStatus?.defaultBookingType,
      },
      tenantId,
      history,
      inboundText: incomingText,
      senderPhone,
      timezone,
      bookingUrl,
      hasBookingCapabilities,
      serviceNameForId: (serviceId: string) => {
        const match = configuredServices.find((s) => s.id === serviceId);
        return typeof match?.name === 'string' ? match.name.trim() : '';
      },
      staffNameForId: (staffId: string) => {
        const match = configuredStaff.find((s) => s.id === staffId);
        return typeof match?.name === 'string' ? match.name.trim() : '';
      },
      mockModelReply: resolveMockModelReply(params.mockModelReply),
      mockPass2Reply: resolveMockModelReply(params.mockPass2Reply),
    });

    rawModelText = turn.rawModelText;
    replyText = stripLeadTags(turn.customerText);
    booked = turn.booked;

    if (conversationId) {
      try {
        await maybeSendBusinessLeadEmail({
          tenantId,
          chatbotId,
          conversationId,
          channelType: 'chat',
          assistantText: rawModelText || replyText,
          userText: incomingText,
        });
      } catch (err) {
        console.error('[WhatsApp Reply] Lead notification error', err);
      }
    }

    if (
      booked &&
      conversationId &&
      hasConnectedCalendar &&
      (bookingMode === 'single_calendar' || bookingMode === 'multi_calendar')
    ) {
      await markDashboardCalendarBooked(supabaseAdmin, conversationId);
    }
  }

  const storedAssistant = stripCustomerFacingTags(replyText, { trim: true });
  if (conversationId && insideWindow) {
    await supabaseAdmin.from('messages').insert({
      conversation_id: conversationId,
      tenant_id: tenantId,
      sender_type: 'bot',
      text_content: storedAssistant,
    });
  }

  if (!accessToken || !phoneNumberId) {
    console.warn(
      `[WhatsApp Reply] No Meta access token or phone number id for tenant ${tenantId}. Reply stored but not dispatched.`,
    );
    return { replied: false, replyText: storedAssistant };
  }

  const dispatch = await dispatchWhatsAppCustomerReply({
    phoneNumberId,
    to: senderPhone,
    accessToken,
    lastInboundAt,
    freeFormText: storedAssistant,
    customerName: senderName,
    businessName,
    bookingUrl: bookingUrl || undefined,
  });

  if (dispatch.success && dispatch.data?.messages?.[0]?.id) {
    try {
      await supabaseAdmin.from('whatsapp_messages').insert({
        tenant_id: tenantId,
        contact_id: contactId || null,
        wa_message_id: dispatch.data.messages[0].id,
        direction: 'outbound',
        type: dispatch.mode === 'template' ? 'template' : 'text',
        status: 'sent',
        body: dispatch.body,
        pricing_category: dispatch.mode === 'template' ? 'utility' : 'service',
        billable: dispatch.mode === 'template',
      });

      const today = new Date().toISOString().split('T')[0];
      const { data: usage } = await supabaseAdmin
        .from('whatsapp_usage_daily')
        .select('id, outbound, outbound_template')
        .eq('tenant_id', tenantId)
        .eq('date', today)
        .maybeSingle();

      await supabaseAdmin.from('whatsapp_usage_daily').upsert(
        {
          tenant_id: tenantId,
          date: today,
          outbound: (usage?.outbound || 0) + 1,
          outbound_template:
            dispatch.mode === 'template'
              ? (usage?.outbound_template || 0) + 1
              : usage?.outbound_template || 0,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id,date' },
      );

      await recordOutboundWhatsAppAiUsage(supabaseAdmin, tenantId);
    } catch (err) {
      console.warn('[WhatsApp Reply] Outbound usage record error:', err);
    }
  }

  return { replied: dispatch.success, replyText: dispatch.body, mode: dispatch.mode };
}
