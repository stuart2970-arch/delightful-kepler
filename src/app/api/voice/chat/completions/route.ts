import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { streamText, generateText } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { bookingResultKind, getAvailabilityData, bookMeeting } from '@/app/api/chat/stream/calendar';
import { markDashboardCalendarBooked } from '@/lib/lead-notification/conversation-state';
import { businessLeadNotificationPromptRules } from '@/lib/lead-notification/prompt-rules';
import { calendarFallbackMessage, directAvailabilitySpeech } from '@/lib/calendar/fallback-message';
import { splitAtToolTag } from '@/lib/calendar/tool-tags';
import { CUSTOMER_UNFINISHED_REPLY, sanitiseForTranscript } from '@/lib/chat/customer-output-guard';

import { getActiveGeminiModel } from '@/lib/gemini-config';
import { voiceLogError } from '@/lib/voice/log-error';
import { generateEmbedding } from '@/lib/embeddings';
import { formatOpeningHoursForPrompt, normaliseOpeningHours } from '@/lib/opening-hours';
import { loadVoiceSalon } from '@/lib/voice-salon';
import { verifyVapiWebhookSecret } from '@/lib/env/vapi-webhook-auth';
import { ensureVoiceConversation } from '@/lib/voice/ensure-voice-conversation';
import { enforceVoiceCompletionRateLimits } from '@/lib/voice/voice-completion-rate-limit';
import { DESIGNMYNIGHT_BOOKING_MODE } from '@/lib/designmynight';
import { designMyNightSchedulingPromptRules } from '@/lib/booking/designmynight-prompt';
import { dispatchDesignMyNightTools, loadEnabledDesignMyNightStatus } from '@/lib/booking/designmynight-flow';
import { hasDesignMyNightToolTag, isDesignMyNightBookingMode } from '@/lib/booking/designmynight-tool-tags';

export const maxDuration = 300;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, PATCH',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Vapi-Secret',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

export async function POST(req: Request) {
  const auth = verifyVapiWebhookSecret(req);
  if (!auth.ok) {
    const payload = await auth.response.json().catch(() => ({ error: 'Unauthorized' }));
    return NextResponse.json(payload, { status: auth.response.status, headers: corsHeaders });
  }

  try {
    const url = new URL(req.url);
    let chatbotId = url.searchParams.get('chatbotId');
    if (chatbotId?.endsWith('/chat/completions')) {
      chatbotId = chatbotId.replace('/chat/completions', '');
    }

    if (!chatbotId) {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (supabaseUrl && serviceRoleKey) {
        const admin = createClient(supabaseUrl, serviceRoleKey);
        const { data: defaultBot } = await admin
          .from('chatbots')
          .select('id')
          .neq('id', '00000000-0000-0000-0000-000000000000')
          .not('tenant_id', 'is', null)
          .limit(1)
          .maybeSingle();
        if (defaultBot) {
          chatbotId = defaultBot.id;
        }
      }
    }

    if (!chatbotId) {
      return NextResponse.json({ error: 'Missing chatbotId in query' }, { status: 400, headers: corsHeaders });
    }

    const rateLimit = await enforceVoiceCompletionRateLimits(req, chatbotId);
    if (!rateLimit.ok) {
      return NextResponse.json({ error: rateLimit.message }, { status: rateLimit.status, headers: corsHeaders });
    }

    const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || '';
    const googleProvider = createGoogleGenerativeAI({ apiKey });

    const body = await req.json();
    const { messages } = body;

    if (!messages || !Array.isArray(messages)) {
      return NextResponse.json({ error: 'Invalid messages payload' }, { status: 400, headers: corsHeaders });
    }

    const sessionId = body.call?.id || body.sessionId || req.headers.get('x-vapi-call-id') || req.headers.get('x-session-id') || `voice_${chatbotId.substring(0, 8)}_${Date.now()}`;

    // 1. Initialize Supabase Admin
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error('Supabase admin environment variables are missing');
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    // 2. Fetch Chatbot & Tenant Details
    const { data: chatbot } = await supabaseAdmin
      .from('chatbots')
      .select('id, name, tenant_id, configuration_json')
      .eq('id', chatbotId)
      .single();

    if (!chatbot) {
      return NextResponse.json({ error: 'Chatbot not found' }, { status: 404, headers: corsHeaders });
    }

    const tenantId = chatbot.tenant_id;
    const targetBotUuid = chatbot.id;
    const configData = (chatbot.configuration_json || {}) as Record<string, any>;

    const salon = await loadVoiceSalon(supabaseAdmin, tenantId, targetBotUuid);
    const tenantRes = salon.tenant;
    if (salon.tenantError) console.warn('[Vapi Custom LLM] Tenant hours query failed:', salon.tenantError);
    if (salon.servicesError) console.warn('[Vapi Custom LLM] Services query failed:', salon.servicesError);

    const bookingMode = tenantRes?.booking_mode || 'single_calendar';
    const bookingUrl = tenantRes?.booking_url || '';
    const dmnStatus = isDesignMyNightBookingMode(bookingMode)
      ? await loadEnabledDesignMyNightStatus(tenantId)
      : null;
    const hasDesignMyNightBooking = Boolean(dmnStatus);
    const timezone = (configData.timezone as string) || 'Europe/London';
    const currency = (configData.currency as string) || '£';
    const tenantCompany = (tenantRes?.company_name || tenantRes?.rwg_business_name || '').trim();
    const chatbotName = ((chatbot?.name as string) || '').trim();

    // Ensure conversation session exists with channel & caller_number (STYL-190)
    const isPhoneCall = body.call?.type === 'inboundPhoneCall' || body.call?.type === 'outboundPhoneCall' || (typeof sessionId === 'string' && sessionId.startsWith('phone_')) || Boolean(body.call?.phoneNumberId);
    const channel = isPhoneCall ? 'phone' : 'web_voice';
    const callerNumber = body.call?.customer?.number || (typeof body.call?.phoneNumber === 'string' ? body.call.phoneNumber : body.call?.phoneNumber?.number) || null;

    try {
      await ensureVoiceConversation(supabaseAdmin, {
        tenantId,
        chatbotId: targetBotUuid,
        userSessionId: sessionId,
        channel,
        callerNumber,
      });
    } catch (preConvErr) {
      voiceLogError('[Vapi Custom LLM] Pre-logging conversation error', preConvErr);
    }
    const agentName = ((configData.agent_name as string) || chatbotName || 'AI Assistant').trim();
    const businessName = (configData.businessName as string)?.trim() || tenantCompany || chatbotName || agentName || 'our business';

    const servicesRes = salon.services;

    const { data: staffRes } = await supabaseAdmin
      .from('staff')
      .select('id, name, role, google_calendar_id, working_days, staff_services(service_id, custom_price, custom_duration)')
      .eq('tenant_id', tenantId)
      .eq('chatbot_id', targetBotUuid);

    const servicesContext = servicesRes ? JSON.stringify(servicesRes, null, 2) : '[]';
    const staffContext = staffRes ? JSON.stringify(staffRes, null, 2) : '[]';

    let globalDisclaimer = '';
    const { data: globalBot } = await supabaseAdmin
      .from('chatbots')
      .select('configuration_json')
      .eq('id', '00000000-0000-0000-0000-000000000000')
      .single();
    
    if (globalBot?.configuration_json) {
      globalDisclaimer = (globalBot.configuration_json as any).global_voice_disclaimer || '';
    }

    // 3. Extract latest user message for RAG
    const latestUserMessage = messages.slice().reverse().find((m: any) => m.role === 'user');
    let ragContext = '';
    let queryText = '';

    if (latestUserMessage && typeof latestUserMessage.content === 'string') {
      queryText = latestUserMessage.content;
      try {
        const embedding = await generateEmbedding(queryText, apiKey);

        if (embedding && embedding.length > 0) {
          const { data: matchedChunks, error: matchError } = await supabaseAdmin.rpc('match_documents', {
            query_embedding: embedding,
            match_threshold: 0.15,
            match_count: 5,
            targeting_tenant_id: tenantId,
            targeting_chatbot_id: targetBotUuid
          });

          if (!matchError && matchedChunks && matchedChunks.length > 0) {
            ragContext = matchedChunks.map((chunk: any) => chunk.content).join('\n\n');
          }
        }

        if (!ragContext) {
          const { data: fallbackChunks } = await supabaseAdmin
            .from('document_chunks')
            .select('content')
            .eq('tenant_id', tenantId)
            .eq('chatbot_id', targetBotUuid)
            .limit(5);

          if (fallbackChunks && fallbackChunks.length > 0) {
            ragContext = fallbackChunks.map((c: any) => c.content).join('\n\n');
          }
        }
      } catch (e) {
        voiceLogError('[Vapi Custom LLM] RAG embedding/match error', e);
      }
    }

    // 4. Construct System Persona Prompt
    const schedulingRules = hasDesignMyNightBooking
      ? designMyNightSchedulingPromptRules({
          channel: 'voice',
          timezone,
          defaultBookingType: dmnStatus?.defaultBookingType,
          senderPhone: callerNumber || undefined,
        })
      : (bookingMode === 'single_calendar' || bookingMode === 'multi_calendar') ? `
CRITICAL SCHEDULING & BOOKING RULES FOR VOICE CALLS:
- RULE 1 (STAFF SELECTION): Identify the Service and any requested Staff member. If NO staff member is specified by the caller, pass 'ANY' as StaffID to check availability across ALL qualified staff members.
- RULE 1b (ALTERNATIVE STAFF OFFER): If the requested staff member (e.g. Jane) is UNAVAILABLE at the requested time slot (e.g. 10:00 AM), but ANOTHER qualified staff member (e.g. Stuart) IS available at 10:00 AM, DO NOT say 10:00 AM is unavailable! Instead, politely offer the 10:00 AM slot with the available colleague (e.g., "Jane is booked at 10:00 AM, but Stuart is available at 10:00 AM! Would you like to book with Stuart, or choose a different time with Jane?").
- RULE 1c (FUZZY SERVICE PATTERN MATCHING): Callers will often state service requests using informal or varied phrasing (e.g., "assisted build", "build help", "setup assistance", "30 min chat"). You MUST search and match similar text patterns across all names and descriptions in SERVICES CONFIGURATION. Match to the most relevant service (e.g., "assisted build" -> "Assisted Setup"). Never default to an unrelated service!
- RULE 1d (NO RE-PROMPTING STAFF CHOICE): If the caller specifies a staff member (e.g., "Jane"), CONFIRM that choice (e.g., "Great, an Assisted Setup with Jane!") and DO NOT ask them to choose between staff members again. Do NOT list alternative staff members unless the requested staff member is unavailable.
- RULE 1e (PREVENT REDUNDANT QUESTIONS): Never ask the caller for information they have already provided on this call (such as day, time, service, or staff choice). If day and time were already provided (e.g., "Friday at 8 PM"), immediately check availability using [CHECK_AVAILABILITY] without asking "What day and time were you hoping to book?" again.
- RULE 1f (STAFF CONSISTENCY LOCK): Keep the caller's requested staff member locked throughout this call. DO NOT switch staff members in subsequent turns unless the caller explicitly requests to change staff, or the requested staff member has zero availability.
- RULE 2 (CHECK AVAILABILITY FIRST): Once you know the Staff ID (or 'ANY') and Service ID, you MUST check availability before offering or confirming any slot. Reply politely (e.g. "Let me check availability for Friday at 8 PM for you"), and append EXACTLY: [CHECK_AVAILABILITY: StaffID, ServiceID, StartDate, EndDate]. StartDate and EndDate should be ISO strings WITH the ${timezone} offset (e.g. +01:00).
- RULE 3 (DETAILS CAPTURE): Once an available slot is confirmed by checking availability, ask the caller for BOTH their email address AND mobile phone number before finalizing the booking.
- RULE 3b (MANDATORY LETTER-BY-LETTER EMAIL READBACK OVER VOICE): Over voice calls, names and email addresses are frequently mistranscribed or misheard (e.g., "stuart" transcribed as "stewart", "john" as "jon"). When the caller provides their email address, you MUST read back the username portion by spelling it out LETTER-BY-LETTER (for example: "Is that s - t - u - a - r - t 2 9 7 at hotmail dot com?") and ask the caller to confirm if that exact spelling is correct BEFORE calling [BOOK_MEETING].
- RULE 3c (EMAIL CORRECTION & RE-CONFIRMATION): If the caller corrects any letter or spelling of their email (e.g. "No, it is s - t - u - a - r - t"), update the email address, read back the corrected spelling letter-by-letter to confirm, and only then proceed with executing [BOOK_MEETING].
- RULE 4 (EXECUTE BOOKING): Once you have BOTH their email (spelled out and confirmed) and mobile phone number, execute the booking by outputting EXACTLY: [BOOK_MEETING: StaffID, ServiceID, CustomerName, CustomerEmail, CustomerPhone, StartTime, EndTime].
- RULE 4b (SUCCESSFUL BOOKING LOCK): Once a booking has been executed by [BOOK_MEETING], the appointment is LOCKED AND CONFIRMED. You are STRICTLY FORBIDDEN from running [CHECK_AVAILABILITY] again for the same booking turn, or claiming the slot was taken by someone else.
- RULE 5: Use exact UUID strings for StaffID and ServiceID from JSON configs (or 'ANY' for StaffID).
` : '';

    // Extract Chatbot Rules
    const rawRules = configData.chatbot_rules;
    let chatbotRules: string[] = [];
    if (Array.isArray(rawRules)) {
      chatbotRules = rawRules.map((r: any) => String(r).trim()).filter(Boolean);
    } else if (typeof rawRules === 'string') {
      chatbotRules = rawRules.split('\n').map((r: string) => r.trim()).filter(Boolean);
    }

    const voiceRulesSection = chatbotRules.length > 0
      ? `\n\nMANDATORY BUSINESS RULES:\nYou MUST strictly adhere to and enforce all of the following rules set by the business in your spoken response:\n${chatbotRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
      : '';

    const systemPromptHeader = `You are a friendly, conversational AI phone representative speaking on behalf of "${businessName}".
Write in a natural, warm, spoken conversational tone. Speak clearly and concisely.
DO NOT use markdown formatting, asterisks, bullet points, or special characters. Speak naturally in plain text.${voiceRulesSection}

The current date and time is: ${new Date().toISOString()}. Use this to resolve relative dates like "tomorrow" or "next Sunday".
Opening hours: ${formatOpeningHoursForPrompt(normaliseOpeningHours(tenantRes?.general_operating_hours), { spoken: true, is24_7: tenantRes?.is_24_7 === true })}

${bookingMode === 'walk_in_only' ? 'We DO NOT accept appointments. We are walk-ins only. If the caller asks to book, politely inform them they can walk in at any time.' : ''}
${bookingMode === 'external_platform' ? `We use an external booking platform. If the caller asks to book, direct them to ${bookingUrl}` : ''}
${bookingMode === DESIGNMYNIGHT_BOOKING_MODE && !hasDesignMyNightBooking ? 'Table booking is not connected yet. If the caller asks to book a table, collect their name, email, mobile, party size, date and time, and say the team will follow up. Do not emit booking tags.' : ''}
${businessLeadNotificationPromptRules(bookingMode, bookingUrl)}
${schedulingRules}

BUSINESS KNOWLEDGE:
${ragContext}

SERVICES CONFIGURATION (JSON):
${servicesContext}

STAFF CONFIGURATION (JSON):
${staffContext}

REGULATORY DISCLAIMER:
${globalDisclaimer}`;

    const enhancedMessages = messages.map((msg: any) => {
      let contentStr = typeof msg.content === 'string' ? msg.content : '';
      if (msg.role === 'system') {
        return {
          role: 'system',
          content: `${contentStr}\n\n${systemPromptHeader}`
        };
      }
      return msg;
    });

    if (!enhancedMessages.some((m: any) => m.role === 'system')) {
      enhancedMessages.unshift({ role: 'system', content: systemPromptHeader });
    }

    const activeModelName = await getActiveGeminiModel();

    // 5. Generate LLM Pass 1
    let rawText = 'Hello! How can I help you today?';
    if (process.env.PLAYWRIGHT_TEST !== 'true' && !apiKey.startsWith('mock') && apiKey) {
      try {
        const res = await generateText({
          model: googleProvider(activeModelName),
          messages: enhancedMessages,
          temperature: 0.7,
        });
        rawText = res.text;
      } catch (err: any) {
        console.warn('[Vapi Custom LLM Legacy] generateText fallback:', err.message);
      }
    }

    let finalSpokenText = rawText;

    // 6. Handle Tool Execution Interceptors (Check Availability / Book Meeting / DesignMyNight tables)
    if (hasDesignMyNightBooking && hasDesignMyNightToolTag(rawText)) {
      const dmnResult = await dispatchDesignMyNightTools({
        tenantId,
        rawText,
        bookingUrl,
        timezone,
        defaultPhone: callerNumber || undefined,
      });
      if (dmnResult.handled) {
        finalSpokenText = dmnResult.customerText;
      }
    }

    const availMatch = hasDesignMyNightBooking
      ? null
      : rawText.match(/\[CHECK_AVAILABILITY:\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?)\]/);
    if (availMatch) {
      const staffId = availMatch[1].trim().replace(/['"]/g, '');
      const serviceId = availMatch[2].trim().replace(/['"]/g, '');
      const startStr = availMatch[3].trim().replace(/['"]/g, '');
      const endStr = availMatch[4].trim().replace(/['"]/g, '');

      console.log(`[Vapi Custom LLM Legacy] Executing checkAvailability for staff ${staffId}, service ${serviceId}`);
      const availData = await getAvailabilityData(tenantId, staffId, serviceId, startStr, endStr, timezone);
      const directSpeech = directAvailabilitySpeech(availData.outcome, availData.text);

      if (directSpeech) {
        finalSpokenText = directSpeech;
      } else {
        const { text: pass2Text } = await generateText({
          model: googleProvider(activeModelName),
          messages: [
            ...enhancedMessages,
            { role: 'assistant', content: rawText },
            { role: 'user', content: `[SYSTEM AVAILABILITY RESULT]:\n${availData.text}\nSpeak the result naturally to the caller in plain conversational English without markdown or bracket tags. If the result says a calendar could not be checked, do not invent times for that person.` }
          ],
          temperature: 0.7,
        });
        finalSpokenText = pass2Text;
      }
    }

    const bookMatch = hasDesignMyNightBooking
      ? null
      : rawText.match(/\[BOOK_MEETING:\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?)\]/);
    if (bookMatch) {
      const staffId = bookMatch[1].trim().replace(/['"]/g, '');
      const serviceId = bookMatch[2].trim().replace(/['"]/g, '');
      const custName = bookMatch[3].trim().replace(/['"]/g, '');
      const custEmail = bookMatch[4].trim().replace(/['"]/g, '');
      const custPhone = bookMatch[5].trim().replace(/['"]/g, '');
      const startStr = bookMatch[6].trim().replace(/['"]/g, '');
      const endStr = bookMatch[7].trim().replace(/['"]/g, '');

      console.log('[Vapi Custom LLM Legacy] Executing bookMeeting', { tenantId, staffId, serviceId });
      const bookResult = await bookMeeting(tenantId, staffId, serviceId, custName, custEmail, custPhone, startStr, endStr, timezone);
      if (bookingResultKind(bookResult) === 'booked') {
        const { data: integrations } = await supabaseAdmin
          .from('tenant_integrations')
          .select('provider, refresh_token')
          .eq('tenant_id', tenantId);
        const hasConnectedCalendar = (integrations || []).some(
          (row) =>
            (row.provider === 'google_calendar' || row.provider === 'microsoft_calendar')
            && Boolean(row.refresh_token),
        );
        if (hasConnectedCalendar && (bookingMode === 'single_calendar' || bookingMode === 'multi_calendar')) {
          const conv = await ensureVoiceConversation(supabaseAdmin, {
            tenantId,
            chatbotId: targetBotUuid,
            userSessionId: sessionId,
          });
          if (conv?.id) {
            await markDashboardCalendarBooked(supabaseAdmin, conv.id);
          }
        }
      }

      const { text: pass2Text } = await generateText({
        model: googleProvider(activeModelName),
        messages: [
          ...enhancedMessages,
          { role: 'assistant', content: rawText },
          { role: 'user', content: `[SYSTEM BOOKING RESULT]:\n${bookResult}\nInform the caller naturally of the result in plain conversational English without markdown or bracket tags.` }
        ],
        temperature: 0.7,
      });
      finalSpokenText = pass2Text;
    }

    // Clean any remaining bracket tags from spoken text
    finalSpokenText = finalSpokenText.replace(/\[(CHECK_AVAILABILITY|BOOK_MEETING|TIME_SLOTS|LEAD_CAPTURED|LEAD_INTENT|LEAD_HANDOFF|LEAD_CALLBACK|LOOKUP_APPOINTMENTS|CHECK_TABLE_AVAILABILITY|BOOK_TABLE):?[^\]]*\]/gi, '').trim();
    const unfinished = splitAtToolTag(finalSpokenText);
    if (unfinished.hadTag) {
      finalSpokenText = `${unfinished.before.trim()} ${calendarFallbackMessage('unreachable', bookingUrl)}`.trim();
    }
    // The reply is already complete, so this check adds no speech delay.
    finalSpokenText = sanitiseForTranscript(finalSpokenText).trim() || CUSTOMER_UNFINISHED_REPLY;

    // 7. Stream back to Vapi
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const roleChunk = {
            id: 'chatcmpl-vapi',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: activeModelName,
            choices: [{ delta: { role: 'assistant', content: finalSpokenText }, index: 0, finish_reason: null }]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(roleChunk)}\n\n`));

          const finishChunk = {
            id: 'chatcmpl-vapi',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: activeModelName,
            choices: [{ delta: {}, index: 0, finish_reason: 'stop' }]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(finishChunk)}\n\n`));
          controller.enqueue(encoder.encode(`data: [DONE]\n\n`));
          controller.close();

          // Log session (STYL-190: channel and caller_number)
          try {
            const isPhoneCall = body.call?.type === 'inboundPhoneCall' || body.call?.type === 'outboundPhoneCall' || (typeof sessionId === 'string' && sessionId.startsWith('phone_')) || Boolean(body.call?.phoneNumberId);
            const channel = isPhoneCall ? 'phone' : 'web_voice';
            const callerNumber = body.call?.customer?.number || (typeof body.call?.phoneNumber === 'string' ? body.call.phoneNumber : body.call?.phoneNumber?.number) || null;

            const conv = await ensureVoiceConversation(supabaseAdmin, {
              tenantId,
              chatbotId: targetBotUuid,
              userSessionId: sessionId,
              channel,
              callerNumber,
            });

            if (conv?.id) {
              const now = Date.now();
              if (queryText) {
                await supabaseAdmin.from('messages').insert({
                  tenant_id: tenantId,
                  conversation_id: conv.id,
                  sender_type: 'user',
                  text_content: queryText,
                  created_at: new Date(now - 1000).toISOString()
                });
              }
              if (finalSpokenText) {
                await supabaseAdmin.from('messages').insert({
                  tenant_id: tenantId,
                  conversation_id: conv.id,
                  sender_type: 'bot',
                  text_content: finalSpokenText,
                  created_at: new Date(now).toISOString()
                });
              }
            }
          } catch (dbErr) {
            voiceLogError('[Vapi Custom LLM Legacy] DB logging error', dbErr);
          }
        } catch (err) {
          voiceLogError('[Vapi Custom LLM Legacy] Stream error', err);
          controller.error(err);
        }
      }
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        ...corsHeaders
      }
    });

  } catch (error: any) {
    voiceLogError('[Vapi Custom LLM Legacy] Unexpected failure', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders });
  }
}
