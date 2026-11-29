import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { evaluateVoiceGate, getVapiOrgId, getVapiPrivateKey, requireConfiguredAppUrl } from '@/lib/env/vapi-config';
import { VOICE_ERROR_CODES } from '@/lib/voice/voice-error-codes';
import { voiceUnavailableMessage } from '@/lib/voice/voice-user-messages';
import { checkRateLimit, verifyChatSessionToken } from '@/lib/chat-session';
import { clientIp } from '@/lib/security/auth-rate-limit';
import { verifyTurnstileToken } from '@/lib/security/turnstile';
import { isAllowedEmbedOrigin, resolveWebCallAllowedOrigin } from '@/lib/voice/embed-origin';
import { resolveChatbotVoiceAccess } from '@/lib/voice/chatbot-voice-access';
import { webCallRateLimits } from '@/lib/voice/web-call-rate-limit';
import { signVapiPublicWebCallJwt } from '@/lib/voice/vapi-public-jwt';
import { extractVapiWebCallJoin, sealWebCallAssistant } from '@/lib/voice/vapi-server';

export const dynamic = 'force-dynamic';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-session-token, x-turnstile-token',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

function adminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase admin environment variables are missing');
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function POST(request: Request) {
  try {
    const voiceGate = evaluateVoiceGate();
    if (!voiceGate.allowed) {
      return NextResponse.json(
        { error: voiceGate.reason, code: voiceGate.code },
        { status: 403, headers: corsHeaders },
      );
    }

    const appUrl = requireConfiguredAppUrl();
    if (!appUrl.ok) {
      return NextResponse.json({ error: appUrl.error }, { status: 500, headers: corsHeaders });
    }
    const secret = (process.env.VAPI_WEBHOOK_SECRET || '').trim();
    if (!secret) {
      console.warn('[Web Call] Voice unavailable', { code: VOICE_ERROR_CODES.NO_WEBHOOK_SECRET });
      return NextResponse.json(
        {
          error: voiceUnavailableMessage(VOICE_ERROR_CODES.NO_WEBHOOK_SECRET),
          code: VOICE_ERROR_CODES.NO_WEBHOOK_SECRET,
        },
        { status: 503, headers: corsHeaders },
      );
    }
    const privateKey = getVapiPrivateKey();
    if (!privateKey) {
      console.warn('[Web Call] Voice unavailable', { code: VOICE_ERROR_CODES.NO_PRIVATE_KEY });
      return NextResponse.json(
        {
          error: voiceUnavailableMessage(VOICE_ERROR_CODES.NO_PRIVATE_KEY),
          code: VOICE_ERROR_CODES.NO_PRIVATE_KEY,
        },
        { status: 503, headers: corsHeaders },
      );
    }
    const body = await request.json().catch(() => null);
    const chatbotId = typeof body?.chatbotId === 'string' ? body.chatbotId.trim() : '';
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim().slice(0, 200) : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(chatbotId)) {
      return NextResponse.json({ error: 'chatbotId is required' }, { status: 400, headers: corsHeaders });
    }
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId is required' }, { status: 400, headers: corsHeaders });
    }

    const ip = clientIp(request);
    const limits = webCallRateLimits(request);
    const ipLimit = await checkRateLimit(`rate:web-call:ip:${ip}`, limits.ipPerMin, 60);
    if (!ipLimit.allowed) {
      return NextResponse.json({ error: 'Too many voice call requests. Please try again shortly.' }, { status: 429, headers: corsHeaders });
    }
    const botLimit = await checkRateLimit(`rate:web-call:bot:${chatbotId}`, limits.botPerMin, 60);
    if (!botLimit.allowed) {
      return NextResponse.json({ error: 'This assistant is receiving too many voice call requests.' }, { status: 429, headers: corsHeaders });
    }

    const sessionToken = request.headers.get('x-session-token');
    const turnstileToken = request.headers.get('x-turnstile-token');
    let sessionOk = false;
    if (sessionToken) {
      const verification = verifyChatSessionToken(sessionToken);
      if (
        verification.valid
        && verification.payload?.chatbotId === chatbotId
        && verification.payload?.sessionId === sessionId
      ) {
        sessionOk = true;
      }
    }
    if (!sessionOk) {
      const turnstile = await verifyTurnstileToken(turnstileToken, ip);
      if (!turnstile.ok) {
        return NextResponse.json(
          { error: 'Unauthorized. Valid chat session or Turnstile verification is required.' },
          { status: turnstile.status === 503 ? 503 : 401, headers: corsHeaders },
        );
      }
    }

    const supabase = adminClient();
    const { data: chatbot, error } = await supabase
      .from('chatbots')
      .select('id, tenant_id, voice_enabled')
      .eq('id', chatbotId)
      .maybeSingle();
    if (error || !chatbot?.tenant_id) {
      return NextResponse.json({ error: 'Chatbot not found' }, { status: 404, headers: corsHeaders });
    }

    const { data: tenantRow } = await supabase
      .from('tenants')
      .select('domain')
      .eq('id', chatbot.tenant_id)
      .maybeSingle();
    const tenantDomain = tenantRow?.domain ?? null;
    if (!isAllowedEmbedOrigin(request, tenantDomain)) {
      return NextResponse.json({ error: 'This site is not allowed to start voice for this assistant.' }, { status: 403, headers: corsHeaders });
    }

    const voiceAccess = await resolveChatbotVoiceAccess(supabase, {
      id: chatbot.id,
      tenant_id: chatbot.tenant_id,
      voice_enabled: chatbot.voice_enabled,
    });
    if (!voiceAccess.allowed) {
      return NextResponse.json(
        { error: voiceAccess.reason || 'Voice is not available for this assistant.' },
        { status: 403, headers: corsHeaders },
      );
    }

    const clientAssistant = body?.assistant && typeof body.assistant === 'object' ? body.assistant : {};
    const assistant = sealWebCallAssistant(clientAssistant, {
      url: `${appUrl.url}/api/webhooks/vapi`,
      secret,
    });
    const metadata = {
      ...(assistant.metadata && typeof assistant.metadata === 'object' ? assistant.metadata : {}),
      tenant_id: chatbot.tenant_id,
      chatbot_id: chatbot.id,
      session_id: sessionId,
    };
    assistant.metadata = metadata;

    if (process.env.PLAYWRIGHT_TEST === 'true' && request.headers.get('x-test-mock-vapi-web-call') === '1') {
      const mockId = `mock-web-call-${Date.now()}`;
      return NextResponse.json(
        { id: mockId, webCallUrl: `https://vapi.test/join/${mockId}` },
        { headers: corsHeaders },
      );
    }

    const vapiOrgId = getVapiOrgId();
    if (!vapiOrgId) {
      console.warn('[Web Call] Voice unavailable', { code: VOICE_ERROR_CODES.NO_VAPI_ORG_ID });
      return NextResponse.json(
        {
          error: voiceUnavailableMessage(VOICE_ERROR_CODES.NO_VAPI_ORG_ID),
          code: VOICE_ERROR_CODES.NO_VAPI_ORG_ID,
        },
        { status: 503, headers: corsHeaders },
      );
    }

    const allowedOrigin = resolveWebCallAllowedOrigin(request, appUrl.url);
    const vapiBearerJwt = signVapiPublicWebCallJwt({
      orgId: vapiOrgId,
      privateKey,
      allowedOrigin,
    });

    const vapiRes = await fetch('https://api.vapi.ai/call/web', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${vapiBearerJwt}`,
        'Content-Type': 'application/json',
        Origin: allowedOrigin,
      },
      body: JSON.stringify({ assistant }),
      signal: AbortSignal.timeout(15000),
    });
    if (!vapiRes.ok) {
      const code =
        vapiRes.status === 401 ? VOICE_ERROR_CODES.VAPI_401 : VOICE_ERROR_CODES.VAPI_UPSTREAM;
      console.error('[Web Call] Vapi refused to create the call', {
        status: vapiRes.status,
        code,
        chatbotId,
      });
      return NextResponse.json(
        { error: voiceUnavailableMessage(code), code },
        { status: 502, headers: corsHeaders },
      );
    }
    const created = await vapiRes.json().catch(() => null);
    const join = extractVapiWebCallJoin(created);
    if (!join) {
      console.error('[Web Call] Vapi response had no join URL', { chatbotId });
      return NextResponse.json({ error: 'Could not start the voice call.' }, { status: 502, headers: corsHeaders });
    }

    return NextResponse.json({ id: join.id, webCallUrl: join.webCallUrl }, { headers: corsHeaders });
  } catch (err) {
    console.error('[Web Call] Failed to create call', {
      message: err instanceof Error ? err.message : 'unknown',
    });
    return NextResponse.json({ error: 'Could not start the voice call.' }, { status: 500, headers: corsHeaders });
  }
}