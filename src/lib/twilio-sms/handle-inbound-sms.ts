import type { SupabaseClient } from '@supabase/supabase-js';
import { embed } from 'ai';
import { google } from '@ai-sdk/google';
import { findTenantByDialledTwilioNumber, normalizeDialledE164 } from '@/lib/telephony/tenant-by-twilio-number';
import {
  classifySmsComplianceKeyword,
  liftSmsOptOut,
  normaliseSmsPhone,
  recordSmsOptOut,
} from '@/lib/twilio-sms/opt-out';
import { ensureSmsConversation } from '@/lib/twilio-sms/session';
import { runSmsAssistantTurn } from '@/lib/twilio-sms/run-turn';
import { maybeSendBusinessLeadEmail } from '@/lib/lead-notification/send';
import { stripLeadTags } from '@/lib/lead-notification/tags';
import { resolveMockModelReply } from '@/lib/env/allow-mock-reply';
import { stripCustomerFacingTags } from '@/lib/chat/strip-customer-facing-tags';
import { markDashboardCalendarBooked } from '@/lib/lead-notification/conversation-state';
import { countSmsSegments, recordOutboundSmsUsage } from '@/lib/sms/sms-allowance';
import {
  evaluateInboundReplyAllowance,
  isSmsReplyBlockEnabled,
  markConversationSmsReplyBlocked,
  notifySmsTextsRunOut,
  resolveSmsBusinessPhone,
  smsRunoutPeriodKey,
  SMS_RUNOUT_FINAL_REPLY_METER_LABEL,
  trySendRunoutFinalReply,
} from '@/lib/sms/sms-runout';
import { notifySmsAccountHasNoTexts } from '@/lib/usage-threshold-notify';
import { loadEnabledDesignMyNightStatus } from '@/lib/booking/designmynight-flow';
import { isDesignMyNightBookingMode } from '@/lib/booking/designmynight-tool-tags';

export type TwilioSmsFields = {
  from: string;
  to: string;
  body: string;
};

export type HandleInboundSmsOptions = {
  mockModelReply?: unknown;
  mockPass2Reply?: unknown;
};

export type HandleInboundSmsResult =
  | { kind: 'twiml'; message: string; tenantId?: string }
  | { kind: 'error'; message: string };

async function insertMessage(
  supabase: SupabaseClient,
  payload: { conversation_id: string; tenant_id: string; role: 'user' | 'assistant'; text: string },
) {
  const senderType = payload.role === 'user' ? 'user' : 'bot';
  const { error } = await supabase.from('messages').insert({
    conversation_id: payload.conversation_id,
    tenant_id: payload.tenant_id,
    sender_type: senderType,
    text_content: payload.text,
  });
  if (error) {
    console.error('[Twilio SMS] Message insert error:', error.message);
  }
}

export async function handleInboundTwilioSms(
  supabase: SupabaseClient,
  fields: TwilioSmsFields,
  options: HandleInboundSmsOptions = {},
): Promise<HandleInboundSmsResult> {
  const fromNumber = fields.from.trim();
  const toNumber = fields.to.trim();
  const messageBody = fields.body.trim();

  if (!fromNumber || !messageBody) {
    return { kind: 'twiml', message: 'Thank you for reaching out. Please send a valid text message.' };
  }

  const senderE164 = normaliseSmsPhone(fromNumber) || normalizeDialledE164(fromNumber) || fromNumber;
  const tenantStub = await findTenantByDialledTwilioNumber(supabase, toNumber);
  const complianceKeyword = classifySmsComplianceKeyword(messageBody);

  if (complianceKeyword) {
    if (tenantStub?.id) {
      try {
        if (complianceKeyword === 'opt_out') {
          await recordSmsOptOut(supabase, {
            tenantId: tenantStub.id,
            businessNumber: toNumber,
            customerPhone: senderE164,
            reason: 'stop',
          });
        } else if (complianceKeyword === 'opt_in') {
          await liftSmsOptOut(supabase, {
            tenantId: tenantStub.id,
            customerPhone: senderE164,
          });
        }
      } catch {
        console.error('[Twilio SMS] Compliance keyword was not stored');
      }
    } else {
      console.warn('[Twilio SMS] Compliance keyword for an unknown business number', {
        toTail: toNumber.slice(-4),
      });
    }
    // Twilio long-code STOP filtering already sends the confirmation, then
    // forwards the keyword. Empty TwiML keeps the customer to a single text.
    // This project does not use a Messaging Service or Advanced Opt-Out.
    return { kind: 'twiml', message: '' };
  }

  if (!tenantStub?.id) {
    console.warn('[Twilio SMS] No tenant for inbound To number', { toTail: toNumber.slice(-4) });
    return { kind: 'twiml', message: '' };
  }

  const tenantId = tenantStub.id;

  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select(
      'id, company_name, rwg_business_name, booking_mode, booking_url, general_operating_hours, is_24_7, trading_address_phone, rwg_phone',
    )
    .eq('id', tenantId)
    .maybeSingle();

  if (tenantError || !tenant) {
    console.warn('[Twilio SMS] Tenant row missing after phone match', { tenantId });
    return { kind: 'twiml', message: '' };
  }

  const { data: chatbot } = await supabase
    .from('chatbots')
    .select('id, name, configuration_json')
    .eq('tenant_id', tenantId)
    .neq('id', '00000000-0000-0000-0000-000000000000')
    .limit(1)
    .maybeSingle();

  if (!chatbot) {
    console.warn('[Twilio SMS] No chatbot for tenant', { tenantId });
    return {
      kind: 'twiml',
      message: 'Thanks for your message. This number is not fully set up yet. Please try again later.',
    };
  }

  const chatbotId = chatbot.id;
  const configData = (chatbot.configuration_json || {}) as Record<string, unknown>;
  const timezone = (configData.timezone as string) || 'Europe/London';
  const botName =
    (chatbot.name as string) || (tenant.company_name as string) || (tenant.rwg_business_name as string) || 'StyleFlo';
  const businessName =
    (configData.businessName as string)?.trim() ||
    (tenant.company_name as string)?.trim() ||
    (tenant.rwg_business_name as string)?.trim() ||
    botName;

  const conversation = await ensureSmsConversation(supabase, {
    tenantId,
    chatbotId,
    senderE164,
  });

  await insertMessage(supabase, {
    conversation_id: conversation.id,
    tenant_id: tenantId,
    role: 'user',
    text: messageBody,
  });

  if (isSmsReplyBlockEnabled()) {
    const replyAllowance = await evaluateInboundReplyAllowance(tenantId, supabase);
    if (replyAllowance.blockReply) {
      await markConversationSmsReplyBlocked(supabase, conversation.id);

      if (replyAllowance.gateReason === 'no_mobile_bolt_on') {
        try {
          await notifySmsAccountHasNoTexts(tenantId);
        } catch (noticeErr: unknown) {
          console.error('[Twilio SMS] No-texts account notice failed', noticeErr);
        }
      } else {
        try {
          await notifySmsTextsRunOut(tenantId, supabase);
        } catch (noticeErr: unknown) {
          console.error('[Twilio SMS] Texts run-out notice failed', noticeErr);
        }
      }

      const businessPhone = resolveSmsBusinessPhone(tenant);
      const allocated = replyAllowance.balance?.allocated ?? 0;
      const runoutPeriodKey = replyAllowance.runoutPeriodKey ?? smsRunoutPeriodKey(allocated);

      try {
        const finalReply = await trySendRunoutFinalReply(supabase, {
          tenantId,
          customerPhoneE164: senderE164,
          businessName,
          businessPhone,
          runoutPeriodKey,
        });

        if (finalReply.sent) {
          await insertMessage(supabase, {
            conversation_id: conversation.id,
            tenant_id: tenantId,
            role: 'assistant',
            text: finalReply.body,
          });
          try {
            await recordOutboundSmsUsage(
              supabase,
              tenantId,
              countSmsSegments(finalReply.body),
              SMS_RUNOUT_FINAL_REPLY_METER_LABEL,
              finalReply.body,
            );
          } catch (meterErr: unknown) {
            console.error('[Twilio SMS] Final run-out reply metering failed:', meterErr);
          }
          return { kind: 'twiml', message: finalReply.body, tenantId };
        }
      } catch (finalErr: unknown) {
        console.error('[Twilio SMS] Final run-out reply failed', finalErr);
      }

      return { kind: 'twiml', message: '', tenantId };
    }
  }

  const [servicesRes, staffRes, integrationsRes] = await Promise.all([
    supabase
      .from('services')
      .select('id, name, duration_minutes, price, staff_services(staff_id)')
      .eq('tenant_id', tenantId)
      .or(`chatbot_id.eq.${chatbotId},chatbot_id.is.null`),
    supabase
      .from('staff')
      .select('id, name, google_calendar_id, working_days')
      .eq('tenant_id', tenantId)
      .or(`chatbot_id.eq.${chatbotId},chatbot_id.is.null`),
    supabase.from('tenant_integrations').select('provider, refresh_token').eq('tenant_id', tenantId),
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

  let knowledgeContext = '';
  try {
    const { embedding } = await embed({
      model: google.textEmbeddingModel('gemini-embedding-001'),
      value: messageBody,
    });
    const { data: chunks } = await supabase.rpc('match_documents', {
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
    console.warn('[Twilio SMS] RAG search fallback:', message);
    const { data: fallbackChunks } = await supabase
      .from('document_chunks')
      .select('content')
      .eq('chatbot_id', chatbotId)
      .limit(6);
    if (fallbackChunks) {
      knowledgeContext = fallbackChunks.map((c: { content: string }) => c.content).join('\n');
    }
  }

  const { data: historyRows } = await supabase
    .from('messages')
    .select('sender_type, text_content')
    .eq('conversation_id', conversation.id)
    .order('created_at', { ascending: false })
    .limit(10);

  const history = (historyRows || [])
    .slice()
    .reverse()
    .map((row) => ({
      role: row.sender_type === 'user' ? ('user' as const) : ('assistant' as const),
      content: row.text_content || '',
    }))
    .filter((row) => row.content.trim().length > 0);

  const rawRules = configData.chatbot_rules;
  let chatbotRules: string[] = [];
  if (Array.isArray(rawRules)) {
    chatbotRules = rawRules.map((rule) => String(rule).trim()).filter(Boolean);
  } else if (typeof rawRules === 'string') {
    chatbotRules = rawRules.split('\n').map((rule) => rule.trim()).filter(Boolean);
  }

  const serviceNameForId = (serviceId: string) => {
    const match = configuredServices.find((s) => s.id === serviceId);
    return typeof match?.name === 'string' ? match.name.trim() : '';
  };
  const staffNameForId = (staffId: string) => {
    const match = configuredStaff.find((s) => s.id === staffId);
    return typeof match?.name === 'string' ? match.name.trim() : '';
  };

  const mockModelReply = resolveMockModelReply(options.mockModelReply);
  const mockPass2Reply = resolveMockModelReply(options.mockPass2Reply);

  const turn = await runSmsAssistantTurn({
    promptContext: {
      botName,
      businessName,
      senderE164,
      timezone,
      bookingMode,
      bookingUrl,
      servicesContext: JSON.stringify(configuredServices),
      staffContext: JSON.stringify(configuredStaff),
      knowledgeContext,
      chatbotRules,
      generalOperatingHours: tenant.general_operating_hours,
      is24_7: tenant.is_24_7 === true,
      designMyNightEnabled: Boolean(dmnStatus),
      defaultBookingType: dmnStatus?.defaultBookingType,
    },
    tenantId,
    history,
    inboundText: messageBody,
    senderE164,
    timezone,
    bookingUrl,
    hasBookingCapabilities,
    serviceNameForId,
    staffNameForId,
    mockModelReply,
    mockPass2Reply,
  });

  const smsBody = stripLeadTags(turn.customerText);
  const storedAssistant = stripCustomerFacingTags(smsBody, { trim: true });

  try {
    await maybeSendBusinessLeadEmail({
      tenantId,
      chatbotId,
      conversationId: conversation.id,
      channelType: 'chat',
      assistantText: turn.rawModelText || storedAssistant,
      userText: messageBody,
    });
  } catch {
    console.error('[Twilio SMS] Lead notification error');
  }

  if (
    turn.booked &&
    hasConnectedCalendar &&
    (bookingMode === 'single_calendar' || bookingMode === 'multi_calendar')
  ) {
    await markDashboardCalendarBooked(supabase, conversation.id);
  }

  await insertMessage(supabase, {
    conversation_id: conversation.id,
    tenant_id: tenantId,
    role: 'assistant',
    text: storedAssistant,
  });

  try {
    await recordOutboundSmsUsage(
      supabase,
      tenantId,
      countSmsSegments(smsBody),
      'Inbound SMS AI reply',
      smsBody,
    );
  } catch (meterErr: unknown) {
    console.error(
      '[Twilio SMS] Outbound reply metering failed:',
      (meterErr as Error)?.message || meterErr,
    );
  }

  return { kind: 'twiml', message: smsBody, tenantId };
}