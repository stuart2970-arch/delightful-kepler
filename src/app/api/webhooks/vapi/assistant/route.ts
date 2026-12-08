import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

import { getActiveGeminiModel } from '@/lib/gemini-config';
import { evaluateVoiceGate, requireConfiguredAppUrl } from '@/lib/env/vapi-config';
import { verifyVapiWebhookSecret } from '@/lib/env/vapi-webhook-auth';
import { handleEndOfCallReport, unwrapVapiMessage } from '@/lib/voice/end-of-call-report';
import { raiseVapiWebhookUnauthorizedAlert } from '@/lib/voice/vapi-webhook-auth-alert';
import { voiceUnavailableAssistantResponse } from '@/lib/voice/unavailable-assistant';
import { applyCustomLlmModelSecretHeader, VAPI_SERVER_MESSAGES, vapiEndOfCallServer } from '@/lib/voice/vapi-server';
import { applyVapiNoRecordingFlags } from '@/lib/voice/vapi-recording-policy';
import { PHONE_ASSISTANT_MAX_DURATION_SECONDS } from '@/lib/voice/vapi-call-ingest-fields';
import { buildDeepgramTranscriber, DEFAULT_VOICE_FALLBACK_ID } from '@/lib/voice/deepgram-transcriber';
import { findTenantByDialledTwilioNumber } from '@/lib/telephony/tenant-by-twilio-number';

export const dynamic = 'force-dynamic';

// Vapi sends a POST request when a call comes in
export async function POST(request: Request) {
  try {
    const auth = verifyVapiWebhookSecret(request);
    if (!auth.ok) {
      if (auth.response.status === 401) {
        raiseVapiWebhookUnauthorizedAlert({ route: '/api/webhooks/vapi/assistant' });
      }
      return auth.response;
    }

    const body = await request.json();
    const message = unwrapVapiMessage(body);
    const incomingCallId = message?.call?.id || body.call?.id || null;
    console.log('[Vapi Assistant Webhook] Incoming message', {
      type: message?.type || null,
      callId: incomingCallId,
    });
    if (!message || message.type !== 'assistant-request') {
      if (message?.type === 'end-of-call-report') {
        return handleEndOfCallReport(body);
      }
      return NextResponse.json({ success: true, ignored: true });
    }

    const appUrlResult = requireConfiguredAppUrl();
    const callServer = appUrlResult.ok
      ? vapiEndOfCallServer(appUrlResult.url, process.env.VAPI_WEBHOOK_SECRET)
      : undefined;

    const voiceGate = evaluateVoiceGate();
    if (!voiceGate.allowed) {
      return NextResponse.json(voiceUnavailableAssistantResponse(voiceGate.reason, callServer));
    }

    const call = message.call;
    if (!call) {
      console.warn('[Vapi Assistant Webhook] Missing call object in payload.');
      return NextResponse.json({});
    }

    // Extract phone number from all possible Vapi payload properties
    const rawNumber = 
      message.phoneNumber?.number ||
      (typeof call?.phoneNumber === 'string' ? call.phoneNumber : call?.phoneNumber?.number) ||
      call?.to?.phoneNumber ||
      call?.phone_number ||
      call?.customer?.number ||
      '';

    const twilioNumber = rawNumber.trim();
    console.log('[Vapi Assistant Webhook] Assistant request', { callId: call.id || null });

    // Initialize Supabase Admin Client to bypass RLS
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error('Supabase admin environment variables are missing');
    }
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    let tenant: Awaited<ReturnType<typeof findTenantByDialledTwilioNumber>> = null;
    let chatbot: any = null;

    if (twilioNumber) {
      tenant = await findTenantByDialledTwilioNumber(supabaseAdmin, twilioNumber);
    }

    // 2. Fetch the chatbot config if tenant was found
    if (tenant) {
      const { data: matchedChatbot } = await supabaseAdmin
        .from('chatbots')
        .select('id, tenant_id, configuration_json')
        .eq('tenant_id', tenant.id)
        .neq('id', '00000000-0000-0000-0000-000000000000')
        .maybeSingle();

      chatbot = matchedChatbot;
    }

    if (!chatbot || !tenant) {
      console.warn('[Vapi Assistant Webhook] No tenant match for assistant-request', {
        callId: call.id || null,
      });
      return NextResponse.json({});
    }

    const config = (chatbot.configuration_json || {}) as Record<string, any>;
    
    // Resolve Voice ID (ElevenLabs vs PlayHT etc)
    let resolvedVoiceId = config.voice_id || DEFAULT_VOICE_FALLBACK_ID;
    let voiceProvider = 'elevenlabs';

    // If it's a UUID, look it up in voice_personas
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedVoiceId)) {
      const { data: persona } = await supabaseAdmin
        .from('voice_personas')
        .select('external_voice_id, provider')
        .eq('id', resolvedVoiceId)
        .single();
        
      if (persona && persona.external_voice_id) {
        resolvedVoiceId = persona.external_voice_id;
        if (persona.provider === 'playht') {
          voiceProvider = 'playht';
        }
      } else {
        const { data: fallbackPersona } = await supabaseAdmin
          .from('voice_personas')
          .select('external_voice_id, provider')
          .limit(1)
          .maybeSingle();
        resolvedVoiceId = fallbackPersona?.external_voice_id || 'c8MZcZcr0JnMAwkwnTIu';
      }
    }

    const { data: staffRows } = await supabaseAdmin
      .from('staff')
      .select('name')
      .eq('tenant_id', tenant.id)
    const staffKeyterms = (staffRows || [])
      .map((row) => (typeof row.name === 'string' ? row.name.trim() : ''))
      .filter(Boolean);

    const activeModelName = await getActiveGeminiModel();

    if (!appUrlResult.ok) {
      console.error('[Vapi Assistant Webhook] APP_URL is not configured');
      return NextResponse.json(voiceUnavailableAssistantResponse('Voice is currently unavailable.'));
    }
    const appUrl = appUrlResult.url;
    const webhookSecret = (process.env.VAPI_WEBHOOK_SECRET || '').trim();
    const modelOverrides = applyCustomLlmModelSecretHeader(
      {
        provider: 'custom-llm',
        url: `${appUrl}/api/voice/${chatbot.id}/`,
        model: activeModelName,
        messages: [
          {
            role: 'system',
            content: config.system_prompt || 'You are a helpful assistant.',
          },
        ],
      },
      webhookSecret,
    );

    // Include Knowledge Base config if specified in the DB (usually passed as an array of tool/retrieval IDs)
    if (config.knowledge_base_ids) {
      modelOverrides.knowledgeBase = {
         provider: 'vapi',
         knowledgeBaseIds: config.knowledge_base_ids
      };
    }

    const rawBgSound = config.background_sound || 'office';
    const ambientPresets = ['office', 'salon', 'barber', 'coffee-shop', 'restaurant', 'diner'];
    let resolvedBgSound = 'off';
    if (rawBgSound === 'off') {
      resolvedBgSound = 'off';
    } else if (rawBgSound && typeof rawBgSound === 'string' && rawBgSound.startsWith('http')) {
      resolvedBgSound = rawBgSound;
    } else if (rawBgSound && typeof rawBgSound === 'string') {
      const cleanSound = rawBgSound.replace(/-new$/, '');
      const isLocalOrNgrok = appUrl.includes('ngrok') || appUrl.includes('localhost') || appUrl.includes('127.0.0.1');
      if (isLocalOrNgrok) {
        resolvedBgSound = cleanSound === 'diner' ? 'diner' : 'office';
      } else if (ambientPresets.includes(cleanSound)) {
        resolvedBgSound = `${appUrl}/audio/ambient/${cleanSound}.wav`;
      } else if (cleanSound.includes('resaurant')) {
        resolvedBgSound = `${appUrl}/audio/ambient/restaurant.wav`;
      } else {
        resolvedBgSound = `${appUrl}/audio/ambient/office.wav`;
      }
    } else {
      resolvedBgSound = 'office';
    }

    const overrides: any = applyVapiNoRecordingFlags({
      name: config.agent_name || 'Dynamic Assistant',
      firstMessage: config.welcome_message || 'Hello, how can I help you today?',
      maxDurationSeconds: PHONE_ASSISTANT_MAX_DURATION_SECONDS,
      backgroundSound: resolvedBgSound,
      backchannelingEnabled: true,
      ...(callServer ? { server: callServer } : {}),
      serverMessages: [...VAPI_SERVER_MESSAGES],
      startSpeakingPlan: {
        waitSeconds: 0.3,
        smartEndpointingEnabled: true,
        transcriberEndpointingPlan: {
          onPunctuationSeconds: 0.1,
          onNoPunctuationSeconds: 0.3,
          onNumberSeconds: 0.3
        }
      },
      transcriber: buildDeepgramTranscriber(staffKeyterms),
      model: modelOverrides,
      voice: {
        provider: '11labs',
        voiceId: resolvedVoiceId,
        model: 'eleven_turbo_v2_5',
        optimizeStreamingLatency: 3,
        enableSsmlParsing: true
      },
      // variableValues is NOT allowed in the root assistant schema, use metadata!
      metadata: {
        tenant_id: tenant.id,
        chatbot_id: chatbot.id
      }
    });

    console.log('[Vapi Assistant Webhook] Returning custom assistant', {
      callId: call.id || null,
      tenantId: tenant.id,
      chatbotId: chatbot.id,
    });

    // Vapi documentation is inconsistent. Send both root properties and the messageResponse wrapper.
    return NextResponse.json({
      assistant: overrides,
      assistantOverrides: overrides,
      messageResponse: {
        assistant: overrides,
        assistantOverrides: overrides
      }
    });

  } catch (err: any) {
    console.error('[Vapi Assistant Webhook] Error processing webhook:', err);
    return NextResponse.json({});
  }
}
