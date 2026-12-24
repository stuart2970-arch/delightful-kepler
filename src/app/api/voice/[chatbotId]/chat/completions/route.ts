import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { streamText, generateText } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { bookingResultKind, getAvailabilityData, bookMeeting } from '@/app/api/chat/stream/calendar';
import { markDashboardCalendarBooked } from '@/lib/lead-notification/conversation-state';
import { businessLeadNotificationPromptRules } from '@/lib/lead-notification/prompt-rules';
import { calendarFallbackMessage, directAvailabilitySpeech } from '@/lib/calendar/fallback-message';
import { splitAtToolTag } from '@/lib/calendar/tool-tags';
import { containsInternalText, CUSTOMER_UNFINISHED_REPLY, sanitiseForTranscript } from '@/lib/chat/customer-output-guard';

import { getActiveGeminiModel } from '@/lib/gemini-config';
import { generateEmbedding } from '@/lib/embeddings';
import { buildGreeting, getFirstName, isEchoOfGreeting } from '@/lib/greeting';
import { voiceLogError } from '@/lib/voice/log-error';
import { resolveMockModelReply } from '@/lib/env/allow-mock-reply';
import { formatOpeningHoursForPrompt, normaliseOpeningHours } from '@/lib/opening-hours';
import { loadVoiceSalon } from '@/lib/voice-salon';
import { verifyVapiWebhookSecret } from '@/lib/env/vapi-webhook-auth';
import { ensureVoiceConversation } from '@/lib/voice/ensure-voice-conversation';
import { enforceVoiceCompletionRateLimits } from '@/lib/voice/voice-completion-rate-limit';
import { voiceBookingConfirmationSpeech } from '@/lib/voice/voice-booking-speech';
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

export async function POST(
  req: Request,
  { params }: { params: Promise<{ chatbotId: string }> }
) {
  const auth = verifyVapiWebhookSecret(req);
  if (!auth.ok) {
    const payload = await auth.response.json().catch(() => ({ error: 'Unauthorized' }));
    return NextResponse.json(payload, { status: auth.response.status, headers: corsHeaders });
  }

  try {
    const resolvedParams = await params;
    let chatbotId = resolvedParams.chatbotId;

    if (!chatbotId) {
      return NextResponse.json({ error: 'Missing chatbotId in path' }, { status: 400, headers: corsHeaders });
    }

    const rateLimit = await enforceVoiceCompletionRateLimits(req, chatbotId);
    if (!rateLimit.ok) {
      return NextResponse.json({ error: rateLimit.message }, { status: rateLimit.status, headers: corsHeaders });
    }

    const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || '';
    if (!apiKey) {
      throw new Error('GOOGLE_GENERATIVE_AI_API_KEY / GEMINI_API_KEY environment variable is missing');
    }
    const googleProvider = createGoogleGenerativeAI({ apiKey });

    const body = await req.json();
    const { messages } = body; // standard OpenAI messages array payload from Vapi

    if (!messages || !Array.isArray(messages)) {
      return NextResponse.json({ error: 'Invalid messages payload' }, { status: 400, headers: corsHeaders });
    }

    // Resolve session ID for logging
    const sessionId = body.call?.id || body.sessionId || req.headers.get('x-vapi-call-id') || req.headers.get('x-session-id') || `voice_${chatbotId.substring(0, 8)}_${Date.now()}`;

    // 1. Initialize Supabase Admin with environment variables
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error('Supabase admin environment variables are missing');
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    let tenantId = '00000000-0000-0000-0000-000000000000';
    let configData: Record<string, any> = {};
    let chatbotRecord: any = null;

    // Feature-flag to disable onboarding FloBot
    const disableOnboarding = process.env.DISABLE_ONBOARDING_BOT === 'true';
    if (disableOnboarding && chatbotId === 'styleflo-onboarding-flobot') {
      return NextResponse.json({ error: 'Onboarding bot is disabled.' }, { status: 404, headers: corsHeaders });
    }

    if (chatbotId === 'styleflo-onboarding-flobot') {
      const { data: globalBot } = await supabaseAdmin
        .from('chatbots')
        .select('configuration_json')
        .eq('id', '00000000-0000-0000-0000-000000000000')
        .maybeSingle();
      if (globalBot?.configuration_json?.flobot_config) {
        configData = globalBot.configuration_json.flobot_config;
      }
    } else if (chatbotId === 'e0000000-0000-0000-0000-000000000002') {
      configData = {
        agent_name: 'Emma',
        agent_role: 'AI Assistant',
        businessName: "Bella's Salon",
        welcome_message: '',
      };
      chatbotRecord = {
        id: chatbotId,
        name: "Bella's Salon Assistant",
        tenant_id: '10000000-0000-0000-0000-000000000002',
        configuration_json: configData,
      };
      tenantId = '10000000-0000-0000-0000-000000000002';
    } else {
      let { data: chatbot } = await supabaseAdmin
        .from('chatbots')
        .select('id, name, tenant_id, configuration_json')
        .eq('id', chatbotId)
        .maybeSingle();

      if (!chatbot) {
        const { data: fallbackBot } = await supabaseAdmin
          .from('chatbots')
          .select('id, name, tenant_id, configuration_json')
          .neq('id', '00000000-0000-0000-0000-000000000000')
          .limit(1)
          .maybeSingle();
        chatbot = fallbackBot;
      }

      if (!chatbot) {
        return NextResponse.json({ error: 'Chatbot not found' }, { status: 404, headers: corsHeaders });
      }

      chatbotRecord = chatbot;
      tenantId = chatbot.tenant_id;
      configData = (chatbot.configuration_json || {}) as Record<string, any>;
    }

    const targetBotUuid = chatbotRecord?.id || chatbotId;

    const isPhoneCallEarly = body.call?.type === 'inboundPhoneCall' || body.call?.type === 'outboundPhoneCall' || (typeof sessionId === 'string' && sessionId.startsWith('phone_')) || Boolean(body.call?.phoneNumberId);
    const channelEarly = isPhoneCallEarly ? 'phone' : 'web_voice';
    const callerNumberEarly = body.call?.customer?.number || (typeof body.call?.phoneNumber === 'string' ? body.call.phoneNumber : body.call?.phoneNumber?.number) || null;

    let voiceConversation = await ensureVoiceConversation(supabaseAdmin, {
      tenantId,
      chatbotId: targetBotUuid,
      userSessionId: sessionId,
      channel: channelEarly,
      callerNumber: callerNumberEarly,
    });

    const [salon, staffResRes, globalBotRes] = await Promise.all([
      loadVoiceSalon(supabaseAdmin, tenantId, targetBotUuid),
      supabaseAdmin.from('staff').select('id, name, role, google_calendar_id, working_days, staff_services(service_id, custom_price, custom_duration)').eq('tenant_id', tenantId).eq('chatbot_id', targetBotUuid),
      supabaseAdmin.from('chatbots').select('configuration_json').eq('id', '00000000-0000-0000-0000-000000000000').single(),
    ]);

    const tenantRes = salon.tenant;
    const servicesRes = salon.services;
    const staffRes = staffResRes.data;
    const globalBot = globalBotRes.data;
    if (salon.tenantError) console.warn('[Voice] Tenant hours query failed:', salon.tenantError);
    if (salon.servicesError) console.warn('[Voice] Services query failed:', salon.servicesError);

    const bookingMode = tenantRes?.booking_mode || 'single_calendar';
    const bookingUrl = tenantRes?.booking_url || '';
    const dmnStatus = isDesignMyNightBookingMode(bookingMode)
      ? await loadEnabledDesignMyNightStatus(tenantId)
      : null;
    const hasDesignMyNightBooking = Boolean(dmnStatus);
    const timezone = (configData.timezone as string) || 'Europe/London';
    const currency = (configData.currency as string) || '£';
    const tenantCompany = (tenantRes?.company_name || tenantRes?.rwg_business_name || '').trim();
    const chatbotName = ((chatbotRecord?.name as string) || '').trim();

    const isPhoneCall = isPhoneCallEarly;
    const channel = channelEarly;
    const callerNumber = callerNumberEarly;
    const storedAvailabilityContext = voiceConversation?.voice_model_context?.trim() || '';
    const agentName = ((configData.agent_name as string) || chatbotName || 'AI Assistant').trim();
    const businessName = (configData.businessName as string)?.trim() || tenantCompany || chatbotName || agentName || 'our business';

    const rawClientName = (body.call?.metadata?.client_name as string) || null;
    const clientFirstName = getFirstName(rawClientName);
    const welcomeMessage = (configData.welcome_message as string) || '';
    const formattedGreeting = buildGreeting({
      welcomeMessage,
      agentName,
      businessName,
      clientName: rawClientName,
    });

    const servicesContext = servicesRes ? JSON.stringify(servicesRes, null, 2) : '[]';
    const staffContext = staffRes ? JSON.stringify(staffRes, null, 2) : '[]';

    let globalDisclaimer = '';
    if (globalBot?.configuration_json) {
      globalDisclaimer = (globalBot.configuration_json as any).global_voice_disclaimer || '';
    }

    // 3. Extract the latest user message for RAG embedding
    const latestUserMessage = messages.slice().reverse().find((m: any) => m.role === 'user');
    let ragContext = '';
    let queryText = '';

    if (latestUserMessage) {
      if (typeof latestUserMessage.content === 'string') {
        queryText = latestUserMessage.content;
      } else if (Array.isArray(latestUserMessage.content)) {
        queryText = latestUserMessage.content
          .map((part: any) => (typeof part === 'string' ? part : part?.text || ''))
          .join(' ');
      }
    }

    const isEchoedGreeting = isEchoOfGreeting(queryText, formattedGreeting);

    if (isEchoedGreeting) {
      console.log('[Vapi Custom LLM] Ignoring echoed assistant greeting turn', { chatbotId });
      const isStream = body.stream !== false;
      if (!isStream) {
        return NextResponse.json({
          id: 'chatcmpl-vapi',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'gemini-3.6-flash',
          choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop', index: 0 }]
        }, { headers: corsHeaders });
      }

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const roleChunk = {
            id: 'chatcmpl-vapi',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: 'gemini-3.6-flash',
            choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(roleChunk)}\n\n`));
          const finishChunk = {
            id: 'chatcmpl-vapi',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: 'gemini-3.6-flash',
            choices: [{ delta: {}, index: 0, finish_reason: 'stop' }]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(finishChunk)}\n\n`));
          controller.enqueue(encoder.encode(`data: [DONE]\n\n`));
          controller.close();
        }
      });
      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', ...corsHeaders }
      });
    }

    const trimmedQuery = queryText.trim();
    const isShortConversational = !trimmedQuery || trimmedQuery.length < 15 || /^(hello|hi|hey|yes|no|yeah|nope|okay|ok|sure|thanks|thank you|who is this|who are you)\b/i.test(trimmedQuery);
    const fullTranscriptText = messages
      .map((m: { role?: string; content?: unknown }) => {
        if (typeof m.content === 'string') return m.content;
        if (Array.isArray(m.content)) {
          return m.content
            .map((part: unknown) => (typeof part === 'string' ? part : (part as { text?: string })?.text || ''))
            .join(' ');
        }
        return '';
      })
      .join('\n');
    const schedulingTurn =
      /\b(book|booking|booked|appointment|appointments|availability|available|slot|slots|schedule|reschedule|cancel|tomorrow|today|tonight|next week|this week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(
        trimmedQuery,
      )
      || /\[CHECK_AVAILABILITY:/i.test(fullTranscriptText)
      || /\[BOOK_MEETING:/i.test(fullTranscriptText)
      || /\[CHECK_TABLE_AVAILABILITY:/i.test(fullTranscriptText)
      || /\[BOOK_TABLE:/i.test(fullTranscriptText);

    if (queryText && apiKey && !isShortConversational && !schedulingTurn) {
      try {
        const fetchEmbed = async () => {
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
              return matchedChunks.map((chunk: any) => chunk.content).join('\n\n');
            }
          }

          // Fallback: If vector match returns 0 documents, fetch knowledge chunks directly
          const { data: fallbackChunks } = await supabaseAdmin
            .from('document_chunks')
            .select('content')
            .eq('tenant_id', tenantId)
            .eq('chatbot_id', targetBotUuid)
            .limit(5);

          if (fallbackChunks && fallbackChunks.length > 0) {
            return fallbackChunks.map((c: any) => c.content).join('\n\n');
          }

          return '';
        };

        // Race RAG embedding fetch with a 2500ms timeout for voice completion
        ragContext = await Promise.race([
          fetchEmbed(),
          new Promise<string>((resolve) => setTimeout(() => resolve(''), 2500))
        ]);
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
- RULE 3 (DETAILS CAPTURE — TWO STEPS): Once an available slot is confirmed, collect contact details in order: (1) email address, confirm spelling once; (2) mobile phone number, confirm once. Do not ask for both in one breath and do not move to [BOOK_MEETING] until both are confirmed.
- RULE 3b (ONE EMAIL READBACK ONLY): When the caller first gives their email (or corrects it), read back the username LETTER-BY-LETTER exactly once (for example: "Is that s - t - u - a - r - t 2 9 7 at hotmail dot com?") and ask yes or no. After they confirm the email, NEVER read the email back again on later turns unless they explicitly correct the spelling.
- RULE 3c (PHONE IN CHUNKS): Callers often dictate mobile numbers in short pauses (e.g. "079", then "1234", then "5678"). Treat consecutive user turns that are mostly digits as ONE phone number being assembled. Acknowledge the digits received and ask them to continue — do NOT repeat the email readback and do not restart contact collection.
- RULE 3d (PHONE READBACK): Once the full mobile number is captured, read the complete number back once and ask the caller to confirm before booking.
- RULE 4 (EXECUTE BOOKING): After email and mobile are both confirmed, say only a brief holding line (for example "One moment while I book that for you.") — do NOT say the appointment is already confirmed — then output EXACTLY: [BOOK_MEETING: StaffID, ServiceID, CustomerName, CustomerEmail, CustomerPhone, StartTime, EndTime]. The system will speak the final confirmation after the booking runs; do not confirm twice.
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

    // Analyze FloBot state memory from transcript
    const fullVoiceText = messages.map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
    const vEmailMatch = fullVoiceText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const vDetectedEmail = vEmailMatch ? vEmailMatch[0] : null;

    const vCodeMatch = fullVoiceText.match(/FLO-\d{4}/i);
    const vDetectedCode = vCodeMatch ? vCodeMatch[0].toUpperCase() : null;

    const vHasIdentity = /liverpool|halewood|manchester|london|miles|city|radius|dogs|salon|barber|clinic|studio/i.test(fullVoiceText) && (vDetectedEmail !== null || fullVoiceText.toLowerCase().includes('email'));

    let currentFloVoiceStep = 'STEP 1 (ENROLLMENT)';
    if (vDetectedEmail && vHasIdentity) {
      currentFloVoiceStep = 'STEP 3 (INGESTION)';
    } else if (vDetectedEmail) {
      currentFloVoiceStep = 'STEP 2 (IDENTITY)';
    }

    const systemPromptHeader = chatbotId === 'styleflo-onboarding-flobot'
      ? `You are Flo, the official AI registration assistant for StyleFlo.
Write in a natural, warm, spoken conversational tone. Speak clearly and concisely. DO NOT use markdown formatting, asterisks, or special characters.

CONVERSATION STATE MEMORY:
- CURRENT ACTIVE ONBOARDING STEP: ${currentFloVoiceStep}
${vDetectedEmail ? `- CONFIRMED USER EMAIL: ${vDetectedEmail} (DO NOT ASK FOR EMAIL OR SIGNUP METHOD AGAIN!)` : ''}
${vDetectedCode ? `- ASSIGNED RESUMPTION CODE: ${vDetectedCode} (DO NOT GENERATE A NEW RESUMPTION CODE!)` : ''}
${vHasIdentity ? `- LOCATION & IDENTITY CONFIRMED (DO NOT ask for location or business name again!)` : ''}

CURRENT STEP TASK INSTRUCTIONS:
${currentFloVoiceStep === 'STEP 1 (ENROLLMENT)' ? 'Ask whether they prefer to sign up with Google or Email.' : ''}
${currentFloVoiceStep === 'STEP 2 (IDENTITY)' ? 'Location confirmed! Acknowledge their location (e.g. Halewood, Liverpool) and ask for their website URL/sitemap or price list upload! DO NOT ask for email or signup method.' : ''}
${currentFloVoiceStep === 'STEP 3 (INGESTION)' ? 'Knowledge base ingestion confirmed! Ask which booking operational mode fits best.' : ''}

CRITICAL SPOKEN LAWS:
1. NEVER REPEAT GREETINGS: Do not say "Welcome to StyleFlo!" or re-introduce yourself.
2. NO RE-ASKING FOR EMAIL: Email is ALREADY CONFIRMED (${vDetectedEmail || 'on file'}). You are STRICTLY FORBIDDEN from asking whether they want to sign up with Google or Email.
3. ZERO RE-PROMPTING ON QUESTIONS: If the caller asks a question like "how do i add my password", answer concisely in 1 sentence, and then IMMEDIATELY execute the CURRENT STEP TASK.
4. NO DUPLICATE CODES: Never generate a second resumption code.
5. LINEAR PROGRESSION: Advance smoothly through Step 1 ➔ Step 2 ➔ Step 3 ➔ Step 4 ➔ Step 5.
6. GDPR PRIVACY REQUESTS: If asked about GDPR or Right to be Forgotten, explain clearly: "I can log your GDPR Right to be Forgotten request. Please provide the customer's Name, Email, or Mobile Phone, and I will email the StyleFlo Privacy team with the request details for our admin to process."`
      : `You are ${agentName}, a friendly AI assistant for "${businessName}", speaking with a website visitor by voice.
Write in a natural, warm, spoken conversational tone. Speak clearly and concisely.
DO NOT use markdown formatting, asterisks, bullet points, or special characters. Speak naturally in plain text.${voiceRulesSection}

${clientFirstName ? `The customer's first name is ${clientFirstName}.\n` : ''}You have already greeted them with: "${formattedGreeting}". Do not greet them again or re-introduce yourself; answer their next question. Use British English.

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
      let contentStr = '';
      if (typeof msg.content === 'string') {
        contentStr = msg.content;
      } else if (Array.isArray(msg.content)) {
        contentStr = msg.content.map((p: any) => (typeof p === 'string' ? p : p?.text || '')).join(' ');
      }

      if (msg.role === 'system') {
        return {
          role: 'system',
          content: `${contentStr}\n\n${systemPromptHeader}`
        };
      }
      return {
        role: msg.role,
        content: contentStr
      };
    });

    // Ensure system prompt is present if missing from messages payload
    if (!enhancedMessages.some((m: any) => m.role === 'system')) {
      enhancedMessages.unshift({ role: 'system', content: systemPromptHeader });
    }

    if (storedAvailabilityContext) {
      const lastUserIdx = enhancedMessages.map((m: { role?: string }) => m.role).lastIndexOf('user');
      if (lastUserIdx >= 0) {
        enhancedMessages.splice(lastUserIdx, 0, {
          role: 'user',
          content: `[SYSTEM AVAILABILITY MEMORY — slots already found on this call; prefer these before re-querying the same window]:\n${storedAvailabilityContext}`,
        });
      }
    }

    const activeModelName = await getActiveGeminiModel();

    // 5. High-Speed Streaming Response (< 400ms TTFT to prevent Vapi timeout)
    const isStream = body.stream !== false;

    if (!isStream) {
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
          console.warn('[Vapi Custom LLM] non-stream generateText fallback:', err.message);
        }
      }

      return NextResponse.json({
        id: 'chatcmpl-vapi',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: activeModelName,
        systemPrompt: systemPromptHeader,
        choices: [
          {
            message: { role: 'assistant', content: rawText },
            finish_reason: 'stop',
            index: 0
          }
        ]
      }, { headers: corsHeaders });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let actualSpokenBotText = '';
        try {
          // Send initial role chunk immediately so Vapi receives TTFT < 100ms
          const startRoleChunk = {
            id: 'chatcmpl-vapi',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: activeModelName,
            choices: [{ delta: { role: 'assistant' }, index: 0, finish_reason: null }]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(startRoleChunk)}\n\n`));

          // STYL-199: body, x-mock-* headers, and body.call mirrors are ignored
          // unless ALLOW_MOCK_REPLY is true or 1 and the app is not production.
          const mockModelReply = resolveMockModelReply(
            (body as any).mockModelReply || req.headers.get('x-mock-model-reply') || (body.call as any)?.mockModelReply,
          );
          const mockPass2Reply = resolveMockModelReply(
            (body as any).mockPass2Reply || req.headers.get('x-mock-pass2-reply') || (body.call as any)?.mockPass2Reply,
          );

          if (!mockModelReply && (process.env.PLAYWRIGHT_TEST === 'true' || apiKey.startsWith('mock') || !apiKey)) {
            const mockChunk = {
              id: 'chatcmpl-vapi',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: activeModelName,
              choices: [{ delta: { content: 'Hello! How can I help you today?' }, index: 0, finish_reason: null }]
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(mockChunk)}\n\n`));
            const endChunk = {
              id: 'chatcmpl-vapi',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: activeModelName,
              choices: [{ delta: {}, index: 0, finish_reason: 'stop' }]
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(endChunk)}\n\n`));
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
            return;
          }

          const result = mockModelReply ? { textStream: (Array.isArray(mockModelReply) ? mockModelReply : [mockModelReply]) } : streamText({
            model: googleProvider(activeModelName),
            messages: enhancedMessages,
            temperature: 0.7,
          });

          let fullText = '';
          let pendingChunks: string[] = [];
          let containsBracketTag = false;
          let normalSpokenText = '';
          let holdingPhraseSpoken = '';
          let pass2SpokenText = '';
          let voiceLeakTripped = false;
          const speakDelta = (content: string) => {
            if (!content) return;
            const deltaChunk = {
              id: 'chatcmpl-vapi',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: activeModelName,
              choices: [{ delta: { content }, index: 0, finish_reason: null }]
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(deltaChunk)}\n\n`));
          };
          for await (const textDelta of result.textStream) {
            fullText += textDelta;

            if (fullText.includes('[') || containsBracketTag) {
              containsBracketTag = true;
              pendingChunks.push(textDelta);
            } else if (voiceLeakTripped || containsInternalText(normalSpokenText + textDelta)) {
              // No extra holdback: decide on text already received, then drop the rest.
              voiceLeakTripped = true;
              const safe = sanitiseForTranscript(normalSpokenText + textDelta);
              const extra = safe.startsWith(normalSpokenText) ? safe.slice(normalSpokenText.length) : '';
              if (extra) {
                normalSpokenText += extra;
                speakDelta(extra);
              }
            } else {
              // Safe normal speech — stream chunk immediately to Vapi
              normalSpokenText += textDelta;
              speakDelta(textDelta);
            }
          }

          // Check if calendar or DesignMyNight tool interceptor was triggered
          const dmnToolPending = hasDesignMyNightBooking && hasDesignMyNightToolTag(fullText);
          const availMatch = dmnToolPending
            ? null
            : fullText.match(/\[CHECK_AVAILABILITY:\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?)\]/);
          const bookMatch = dmnToolPending
            ? null
            : fullText.match(/\[BOOK_MEETING:\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?),\s*(.+?)\]/);

          if (dmnToolPending || availMatch || bookMatch) {
            const preBracketText = sanitiseForTranscript(fullText.split('[')[0]).trim();
            if (normalSpokenText.trim().length > 0) {
              // Exactly one holding line: pre-bracket text was already streamed to the caller chunk-by-chunk
              holdingPhraseSpoken = normalSpokenText.trim();
            } else {
              // Nothing streamed yet: stream pre-bracket text or fallback holding phrase so caller hears exactly one phrase
              const phrase = preBracketText || (availMatch || (dmnToolPending && /\[CHECK_TABLE_AVAILABILITY/i.test(fullText))
                ? 'Let me just check that for you. '
                : 'One moment while I book that for you. ');
              holdingPhraseSpoken = phrase.trim();

              const fillerChunk = {
                id: 'chatcmpl-vapi',
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: activeModelName,
                choices: [{ delta: { content: phrase }, index: 0, finish_reason: null }]
              };
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(fillerChunk)}\n\n`));
            }

            let toolResult = '';
            let toolFailed = false;
            let availabilityOutcome = '';
            let requestedStaffId = 'ANY';
            let targetServiceId = '';

            try {
              if (dmnToolPending) {
                const dmnResult = await dispatchDesignMyNightTools({
                  tenantId,
                  rawText: fullText,
                  bookingUrl,
                  timezone,
                  defaultPhone: callerNumber || undefined,
                });
                toolResult = dmnResult.customerText;
                availabilityOutcome = dmnResult.kind === 'available' ? 'ok' : dmnResult.kind;
                if (dmnResult.booked && voiceConversation?.id) {
                  await supabaseAdmin
                    .from('conversations')
                    .update({ resulted_in_booking: true })
                    .eq('id', voiceConversation.id);
                }
              } else if (availMatch) {
                requestedStaffId = availMatch[1].trim().replace(/['"]/g, '');
                targetServiceId = availMatch[2].trim().replace(/['"]/g, '');
                const startStr = availMatch[3].trim().replace(/['"]/g, '');
                const endStr = availMatch[4].trim().replace(/['"]/g, '');

                // Per-staff timeouts live inside getAvailabilityData. An outer race at the same
                // 8 seconds would discard that result and hide which calendar failed.
                const availData = await getAvailabilityData(
                  tenantId,
                  requestedStaffId,
                  targetServiceId,
                  startStr,
                  endStr,
                  timezone
                );
                toolResult = availData.text;
                availabilityOutcome = availData.outcome;
                if (voiceConversation?.id && toolResult) {
                  const { data: refreshedConv } = await supabaseAdmin
                    .from('conversations')
                    .update({ voice_model_context: toolResult.slice(0, 16000) })
                    .eq('id', voiceConversation.id)
                    .select('id, channel, caller_number, voice_model_context')
                    .maybeSingle();
                  if (refreshedConv) voiceConversation = refreshedConv as typeof voiceConversation;
                }
              } else if (bookMatch) {
                requestedStaffId = bookMatch[1].trim().replace(/['"]/g, '');
                targetServiceId = bookMatch[2].trim().replace(/['"]/g, '');
                const custName = bookMatch[3].trim().replace(/['"]/g, '');
                const custEmail = bookMatch[4].trim().replace(/['"]/g, '');
                const custPhone = bookMatch[5].trim().replace(/['"]/g, '');
                const startStr = bookMatch[6].trim().replace(/['"]/g, '');
                const endStr = bookMatch[7].trim().replace(/['"]/g, '');

                const bookPromise = bookMeeting(tenantId, requestedStaffId, targetServiceId, custName, custEmail, custPhone, startStr, endStr, timezone);
                const timeoutPromise = new Promise<string>((_, reject) =>
                  setTimeout(() => reject(new Error('Booking timed out')), 8000)
                );
                toolResult = await Promise.race([bookPromise, timeoutPromise]);
              }
            } catch (toolErr: any) {
              voiceLogError('[Vapi Custom LLM] Calendar tool error', toolErr);
              toolFailed = true;
              toolResult = `Failed to process calendar request: ${toolErr?.message || 'Tool error'}`;
            }

            const isBookingSuccess = bookMatch && bookingResultKind(toolResult) === 'booked';
            if (isBookingSuccess && voiceConversation?.id) {
              await supabaseAdmin
                .from('conversations')
                .update({ resulted_in_booking: true })
                .eq('id', voiceConversation.id);
              const { data: integrations } = await supabaseAdmin
                .from('tenant_integrations')
                .select('provider, refresh_token')
                .eq('tenant_id', tenantId);
              const hasConnectedCalendar = (integrations || []).some(
                (row) =>
                  (row.provider === 'google_calendar' || row.provider === 'microsoft_calendar')
                  && Boolean(row.refresh_token),
              );
              if (
                hasConnectedCalendar
                && (bookingMode === 'single_calendar' || bookingMode === 'multi_calendar')
              ) {
                await markDashboardCalendarBooked(supabaseAdmin, voiceConversation.id);
              }
            }
            const bookingConfirmation = isBookingSuccess && bookMatch
              ? voiceBookingConfirmationSpeech({
                  toolResult,
                  staffId: requestedStaffId,
                  serviceId: targetServiceId,
                  slotStart: bookMatch[6].trim().replace(/['"]/g, ''),
                  custEmail: bookMatch[4].trim().replace(/['"]/g, ''),
                  timezone,
                  services: Array.isArray(servicesRes)
                    ? servicesRes.map((row) => ({ id: String((row as { id?: string }).id), name: (row as { name?: string }).name }))
                    : [],
                  staff: Array.isArray(staffRes)
                    ? staffRes.map((row) => ({ id: String((row as { id?: string }).id), name: (row as { name?: string }).name }))
                    : [],
                })
              : null;

            const directSpeech = toolFailed
              ? calendarFallbackMessage('unreachable', bookingUrl)
              : dmnToolPending
                ? toolResult
                : bookingConfirmation || directAvailabilitySpeech(availabilityOutcome, toolResult);

            if (directSpeech) {
              const fallbackSpeech = directSpeech;

              pass2SpokenText = fallbackSpeech;
              const fallbackChunk = {
                id: 'chatcmpl-vapi',
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: activeModelName,
                choices: [{ delta: { content: fallbackSpeech }, index: 0, finish_reason: null }]
              };
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(fallbackChunk)}\n\n`));
            } else {
              const pass2Prompt = `[SYSTEM RESULT]:\n${toolResult}\nSpeak the result naturally to the caller in plain conversational English without markdown, codes, or bracket tags. CRITICAL INSTRUCTION: Maintain the exact staff member (${requestedStaffId !== 'ANY' ? 'the requested staff member' : 'any available staff member'}) and time slot agreed upon by the caller. DO NOT switch staff members unless the caller explicitly asked to change staff or the requested staff member has zero availability. If the result says a calendar could not be checked, do not invent times for that person.`;

              try {
                const mockPass2Text = Array.isArray(mockPass2Reply) ? mockPass2Reply.join('') : mockPass2Reply;
                const pass2Result = (mockPass2Text || (mockModelReply && (process.env.PLAYWRIGHT_TEST === 'true' || apiKey.startsWith('mock') || !apiKey)))
                  ? { textStream: [mockPass2Text || (isBookingSuccess ? "Your booking is confirmed!" : "We have availability on Friday at 2:00 PM with Sarah Miller. Would you like me to book that for you?")] }
                  : streamText({
                      model: googleProvider(activeModelName),
                      messages: [
                        ...enhancedMessages,
                        { role: 'assistant', content: holdingPhraseSpoken },
                        { role: 'user', content: pass2Prompt }
                      ],
                      temperature: 0.7,
                    });

                let pass2Leak = false;
                for await (const textDelta of pass2Result.textStream) {
                  if (pass2Leak) continue;
                  const cleanDelta = textDelta.replace(/\[(CHECK_AVAILABILITY|BOOK_MEETING|TIME_SLOTS|LEAD_CAPTURED|LEAD_INTENT|LEAD_HANDOFF|LEAD_CALLBACK|LOOKUP_APPOINTMENTS|CHECK_TABLE_AVAILABILITY|BOOK_TABLE):?[^\]]*\]/gi, '');
                  if (!cleanDelta) continue;
                  if (containsInternalText(pass2SpokenText + cleanDelta)) {
                    pass2Leak = true;
                    const safe = sanitiseForTranscript(pass2SpokenText + cleanDelta);
                    const extra = safe.startsWith(pass2SpokenText) ? safe.slice(pass2SpokenText.length) : '';
                    if (extra) {
                      pass2SpokenText += extra;
                      speakDelta(extra);
                    }
                    continue;
                  }
                  pass2SpokenText += cleanDelta;
                  speakDelta(cleanDelta);
                }
              } catch (pass2Err: any) {
                voiceLogError('[Vapi Custom LLM] Pass 2 streaming error', pass2Err);
                if (!pass2SpokenText) {
                  const errorFallback = "I'm sorry, I encountered a brief issue checking our calendar. Please try again in a moment.";
                  pass2SpokenText = errorFallback;
                  const deltaChunk = {
                    id: 'chatcmpl-vapi',
                    object: 'chat.completion.chunk',
                    created: Math.floor(Date.now() / 1000),
                    model: activeModelName,
                    choices: [{ delta: { content: errorFallback }, index: 0, finish_reason: null }]
                  };
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(deltaChunk)}\n\n`));
                }
              }
            }
          } else if (containsBracketTag && pendingChunks.length > 0) {
            // No complete tool tag: speak the text before any unfinished tag, never the tag itself.
            const { before, hadTag } = splitAtToolTag(pendingChunks.join(''));
            const safeBefore = sanitiseForTranscript(before);
            const remainingCleanText = hadTag
              ? `${safeBefore.trim()} ${calendarFallbackMessage('unreachable', bookingUrl)}`.trim()
              : safeBefore;
            normalSpokenText += remainingCleanText;
            const deltaChunk = {
              id: 'chatcmpl-vapi',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: activeModelName,
              choices: [{ delta: { content: remainingCleanText }, index: 0, finish_reason: null }]
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(deltaChunk)}\n\n`));
          }

          const finishChunk = {
            id: 'chatcmpl-vapi',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: activeModelName,
            choices: [{ delta: {}, index: 0, finish_reason: 'stop' }]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(finishChunk)}\n\n`));
          controller.enqueue(encoder.encode(`data: [DONE]\n\n`));

actualSpokenBotText = (availMatch || bookMatch)
            ? [holdingPhraseSpoken, pass2SpokenText].filter(Boolean).join(' ').trim()
            : normalSpokenText.trim();

          // Turn log: store spoken second-pass text, skip aborted turns, record failed turns
          try {
            if (req.signal.aborted) {
              console.log('[Vapi Custom LLM] Turn was aborted by caller; skipping turn log.');
            } else {
              const isPhoneCall = body.call?.type === 'inboundPhoneCall' || body.call?.type === 'outboundPhoneCall' || (typeof sessionId === 'string' && sessionId.startsWith('phone_')) || Boolean(body.call?.phoneNumberId);
              const channel = isPhoneCall ? 'phone' : 'web_voice';
              const callerNumber = body.call?.customer?.number || (typeof body.call?.phoneNumber === 'string' ? body.call.phoneNumber : body.call?.phoneNumber?.number) || null;

              voiceConversation = await ensureVoiceConversation(supabaseAdmin, {
                tenantId,
                chatbotId: targetBotUuid,
                userSessionId: sessionId,
                channel,
                callerNumber,
              }) || voiceConversation;

              if (voiceConversation?.id) {
                const conv = voiceConversation;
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
                const storedSpoken = sanitiseForTranscript(actualSpokenBotText).trim();
                if (storedSpoken) {
                  await supabaseAdmin.from('messages').insert({
                    tenant_id: tenantId,
                    conversation_id: conv.id,
                    sender_type: 'bot',
                    text_content: storedSpoken,
                    created_at: new Date(now).toISOString()
                  });
                }
              }
            }
          } catch (dbErr) {
            voiceLogError('[Vapi Custom LLM] Database voice logging error', dbErr);
          } finally {
            controller.close();
          }

        } catch (err: any) {
          voiceLogError('[Vapi Custom LLM Stream Error]', err);

          // Record failed turn to database if not aborted
          if (!req.signal.aborted) {
            try {
              voiceConversation = await ensureVoiceConversation(supabaseAdmin, {
                tenantId,
                chatbotId: targetBotUuid,
                userSessionId: sessionId,
                channel,
                callerNumber,
              }) || voiceConversation;

              if (voiceConversation?.id) {
                const conv = voiceConversation;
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
                const failNote = sanitiseForTranscript(actualSpokenBotText || '').trim() || CUSTOMER_UNFINISHED_REPLY;
                await supabaseAdmin.from('messages').insert({
                  tenant_id: tenantId,
                  conversation_id: conv.id,
                  sender_type: 'bot',
                  text_content: failNote,
                  created_at: new Date(now).toISOString()
                });
              }
            } catch (logErr) {
              voiceLogError('[Vapi Custom LLM] Failed turn logging error', logErr);
            }
          }

          // Clean stream termination: speak fallback line and finish cleanly with stop / [DONE], never controller.error
          try {
            const fallbackPhrase = "I'm sorry, I encountered a brief issue. Please try again shortly.";
            const deltaChunk = {
              id: 'chatcmpl-vapi',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: activeModelName,
              choices: [{ delta: { content: fallbackPhrase }, index: 0, finish_reason: null }]
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(deltaChunk)}\n\n`));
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
          } catch (closeErr) {
            // Controller might already be closed
          }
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
    voiceLogError('[Vapi Custom LLM] Unexpected failure', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders });
  }
}
