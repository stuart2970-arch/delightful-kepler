import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import {
  DEFAULT_STYLEFLO_BRANDING_HTML,
  REMOVE_STYLEFLO_BRANDING_ADDON_ID,
  tenantHidesStyleFloBranding,
} from '@/lib/billing/branding';
import { getVapiRuntimeConfig, publicVoiceFields } from '@/lib/env/vapi-config';
import { resolveChatbotVoiceAccess } from '@/lib/voice/chatbot-voice-access';
import { assessPersonaNames, recordNameDecision, tenantIsHouse } from '@/lib/moderation/assess-stored-name';
import { knownNamePolicyMessage, type NamePolicyDecision } from '@/lib/moderation/messages';

export const dynamic = 'force-dynamic';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, PATCH',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

// Initialize Supabase Admin Client using service role key
function getSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase admin environment variables are missing');
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    // Feature-flag to disable onboarding FloBot
    const disableOnboarding = process.env.DISABLE_ONBOARDING_BOT === 'true';
    if (disableOnboarding && id === 'styleflo-onboarding-flobot') {
      return NextResponse.json({ error: 'Onboarding bot is disabled.' }, { status: 404, headers: corsHeaders });
    }

    if (id === 'styleflo-onboarding-flobot') {
      let floConfig: any = {};
      try {
        const adminSupabase = getSupabaseAdmin();
        const { data: globalBot } = await adminSupabase
          .from('chatbots')
          .select('configuration_json')
          .eq('id', '00000000-0000-0000-0000-000000000000')
          .maybeSingle();
        if (globalBot?.configuration_json?.flobot_config) {
          floConfig = globalBot.configuration_json.flobot_config;
        }
      } catch (e) {
        console.error('Failed to fetch flobot_config from DB:', e);
      }

      return NextResponse.json({
        id: 'styleflo-onboarding-flobot',
        name: floConfig.name || 'FloBot',
        agentName: floConfig.agentName || 'Flo',
        agentRole: floConfig.agentRole || 'StyleFlo AI Receptionist Builder',
        primaryColor: floConfig.primaryColor || '#260475',
        avatarUrl: floConfig.avatarUrl || floConfig.agentAvatarUrl || null,
        agentAvatarUrl: floConfig.avatarUrl || floConfig.agentAvatarUrl || null,
        welcomeMessage: floConfig.welcomeMessage || "Hi, I'm Flo, your AI registration assistant! Tell me, would you prefer to sign up using your Google account or an email address? (The Google sign-in button is at the top of this chat, or pass me your email address to get started!)",
        brandingHtml: DEFAULT_STYLEFLO_BRANDING_HTML,
        hideStyleFloBranding: false,
        voiceEnabled: floConfig.voiceEnabled ?? false,
        voiceId: floConfig.voiceId || null,
        voiceProvider: '11labs',
        ...publicVoiceFields(),
        requireClientName: false
      }, { headers: corsHeaders });
    }

    if (id === 'e0000000-0000-0000-0000-000000000001') {
      return NextResponse.json({
        tenantId: 't0000000-0000-0000-0000-000000000001',
        name: 'Acme Support Bot',
        primaryColor: '#4F46E5',
        agentName: 'Acme Support Bot',
        agentRole: 'AI Support Assistant',
        agentAvatarUrl: '/avatars/avatar1.png',
        avatarUrl: '/avatars/avatar1.png',
        welcomeMessage: 'Hello! How can I help you today?',
        businessName: 'Acme',
        brandingHtml: DEFAULT_STYLEFLO_BRANDING_HTML,
        hideStyleFloBranding: false,
        brandingUrl: 'https://styleflo.ai',
        voiceEnabled: true,
        ...publicVoiceFields(),
        globalVoiceDisclaimer: '',
        voiceProvider: '11labs',
        voiceId: 'c8MZcZcr0JnMAwkwnTIu',
        backgroundSound: 'office',
        fileUploadEnabled: false,
        requireClientName: false,
        termsVersion: '1.0',
      }, { headers: corsHeaders });
    }

    if (id === 'e0000000-0000-0000-0000-000000000002') {
      return NextResponse.json({
        tenantId: 't0000000-0000-0000-0000-000000000002',
        name: "Bella's Salon Assistant",
        primaryColor: '#EC4899',
        agentName: 'Emma',
        agentRole: 'AI Assistant',
        agentAvatarUrl: '/avatars/avatar1.png',
        avatarUrl: '/avatars/avatar1.png',
        welcomeMessage: '',
        businessName: "Bella's Salon",
        brandingHtml: DEFAULT_STYLEFLO_BRANDING_HTML,
        hideStyleFloBranding: false,
        brandingUrl: 'https://styleflo.ai',
        voiceEnabled: true,
        ...publicVoiceFields(),
        globalVoiceDisclaimer: '',
        voiceProvider: '11labs',
        voiceId: 'c8MZcZcr0JnMAwkwnTIu',
        backgroundSound: 'salon',
        fileUploadEnabled: false,
        requireClientName: true,
        termsVersion: '1.0',
      }, { headers: corsHeaders });
    }

    if (id === '9825855e-d478-443f-b75c-6c0d77039ca6') {
      const supabaseAdmin = getSupabaseAdmin();
      const { data: dbBot } = await supabaseAdmin
        .from('chatbots')
        .select('id, tenant_id, name, primary_color, configuration_json, voice_enabled')
        .eq('id', id)
        .maybeSingle();

      if (!dbBot) {
        return NextResponse.json({
          tenantId: '10000000-0000-0000-0000-000000000002',
          name: 'StyleFlo Homepage Assistant',
          primaryColor: '#260475',
          agentName: 'Flo',
          agentRole: 'AI Receptionist & Assistant',
          agentAvatarUrl: '/avatars/avatar1.png',
          avatarUrl: '/avatars/avatar1.png',
          welcomeMessage: "Hi, you're through to FloChat! How can I help you today?",
          businessName: 'StyleFlo AI',
          brandingHtml: DEFAULT_STYLEFLO_BRANDING_HTML,
          hideStyleFloBranding: false,
          brandingUrl: 'https://styleflo.ai',
          voiceEnabled: true,
          ...publicVoiceFields(),
          globalVoiceDisclaimer: '',
          voiceProvider: '11labs',
          voiceId: 'dqTe8OSrj3PERbkXF8Kx',
          backgroundSound: 'office',
          fileUploadEnabled: false,
          requireClientName: true,
          termsVersion: '1.0',
        }, {
          headers: {
            ...corsHeaders,
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          }
        });
      }
    }

    // Validate UUID format
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid chatbot ID format' }, { status: 400, headers: corsHeaders });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const globalSettingsId = '00000000-0000-0000-0000-000000000000';
    const { data: chatbots, error: chatbotError } = await supabaseAdmin
      .from('chatbots')
      .select('id, tenant_id, name, primary_color, configuration_json, voice_enabled')
      .in('id', [id, globalSettingsId]);

    if (chatbotError || !chatbots || chatbots.length === 0) {
      console.warn(`[Chatbot Config API] Error fetching chatbots: ${id}`);
      return NextResponse.json({ error: 'Chatbot not found' }, { status: 404 });
    }

    const chatbotSettingsId = '00000000-0000-0000-0000-000000000000';
    let chatbot = chatbots.find(b => b.id === id);
    if (!chatbot) {
      const { data: fallbackBot } = await supabaseAdmin
        .from('chatbots')
        .select('id, tenant_id, name, primary_color, configuration_json, voice_enabled')
        .neq('id', chatbotSettingsId)
        .limit(1)
        .maybeSingle();

      if (fallbackBot) {
        chatbot = fallbackBot;
      } else {
        return NextResponse.json({ error: 'Chatbot not found' }, { status: 404 });
      }
    }

    let companyName = '';
    let rwgBusinessName = '';
    
    if (chatbot.tenant_id) {
      const { data: tenantData } = await supabaseAdmin
        .from('tenants')
        .select('company_name, rwg_business_name')
        .eq('id', chatbot.tenant_id)
        .single();
      
      companyName = (tenantData?.company_name as string) || '';
      rwgBusinessName = (tenantData?.rwg_business_name as string) || '';
    }
    
    const voiceAccess = await resolveChatbotVoiceAccess(supabaseAdmin, {
      id: chatbot.id,
      tenant_id: chatbot.tenant_id,
      voice_enabled: chatbot.voice_enabled,
    });
    const voiceFields = publicVoiceFields();
    const isVoiceActive = voiceAccess.voiceEnabled && voiceFields.voiceRuntimeAllowed;
    const voiceProvider = isVoiceActive ? '11labs' : 'none';

    const globalBot = chatbots.find(b => b.id === globalSettingsId);
    const globalConfig = (globalBot?.configuration_json || {}) as Record<string, any>;
    const config = (chatbot.configuration_json || {}) as Record<string, any>;

    let resolvedVoiceId = config.voice_id || 'c8MZcZcr0JnMAwkwnTIu';
    
    // If the voice_id is a valid UUID, look it up in the voice_personas table
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedVoiceId)) {
      const { data: persona } = await supabaseAdmin
        .from('voice_personas')
        .select('external_voice_id')
        .eq('id', resolvedVoiceId)
        .single();
        
      if (persona && persona.external_voice_id) {
        resolvedVoiceId = persona.external_voice_id;
      } else {
        const { data: fallbackPersona } = await supabaseAdmin
          .from('voice_personas')
          .select('external_voice_id')
          .limit(1)
          .maybeSingle();
        resolvedVoiceId = fallbackPersona?.external_voice_id || 'c8MZcZcr0JnMAwkwnTIu';
      }
    }

    const resolvedBusinessName = (config.businessName as string)?.trim() ||
      companyName.trim() ||
      rwgBusinessName.trim() ||
      (chatbot.name as string)?.trim() ||
      '';

    let staffKeyterms: string[] = [];
    if (chatbot.tenant_id) {
      const { data: staffRows } = await supabaseAdmin
        .from('staff')
        .select('name')
        .eq('tenant_id', chatbot.tenant_id);
      staffKeyterms = (staffRows || [])
        .map((row) => (typeof row.name === 'string' ? row.name.trim() : ''))
        .filter(Boolean);
    }

    let hideStyleFloBranding = false;
    if (chatbot.tenant_id) {
      const [{ data: purchaseRows, error: purchaseError }, { data: inclusionRows, error: inclusionError }] = await Promise.all([
        supabaseAdmin
          .from('tenant_active_addons')
          .select('addon_catalog_id, is_active')
          .eq('tenant_id', chatbot.tenant_id)
          .eq('addon_catalog_id', REMOVE_STYLEFLO_BRANDING_ADDON_ID),
        supabaseAdmin
          .from('tenant_addon_inclusions')
          .select('addon_catalog_id, included')
          .eq('tenant_id', chatbot.tenant_id)
          .eq('addon_catalog_id', REMOVE_STYLEFLO_BRANDING_ADDON_ID),
      ]);
      if (purchaseError) console.warn('[Chatbot Config] Could not read branding bolt-on:', purchaseError.message);
      if (inclusionError) console.warn('[Chatbot Config] Include switch is not available yet:', inclusionError.message);
      hideStyleFloBranding = tenantHidesStyleFloBranding({
        purchases: purchaseError ? [] : (purchaseRows || []),
        inclusions: inclusionError ? [] : (inclusionRows || []),
      });
    }

    const storedBranding = typeof globalConfig.branding_html === 'string' ? globalConfig.branding_html.trim() : '';
    const storedAssistantId = (typeof config.vapi_assistant_id === 'string' && config.vapi_assistant_id.trim())
      ? config.vapi_assistant_id.trim()
      : getVapiRuntimeConfig().vapiAssistantId;

    return NextResponse.json({
      tenantId: chatbot.tenant_id,
      name: chatbot.name,
      primaryColor: chatbot.primary_color,
      agentName: config.agent_name || chatbot.name,
      agentRole: config.agent_role || 'AI Assistant',
      agentAvatarUrl: config.agent_avatar_url || config.agentAvatarUrl || config.avatarUrl || '/avatars/avatar1.png',
      avatarUrl: config.agent_avatar_url || config.agentAvatarUrl || config.avatarUrl || '/avatars/avatar1.png',
      welcomeMessage: typeof config.welcome_message === 'string' ? config.welcome_message : '',
      businessName: resolvedBusinessName,
      brandingHtml: storedBranding || DEFAULT_STYLEFLO_BRANDING_HTML,
      hideStyleFloBranding,
      brandingUrl: globalConfig.branding_url || 'https://styleflo.ai',
      voiceEnabled: isVoiceActive,
      ...voiceFields,
      vapiAssistantId: voiceFields.voiceRuntimeAllowed ? storedAssistantId : '',
      globalVoiceDisclaimer: globalConfig.global_voice_disclaimer || '',
      voiceProvider: voiceProvider,
      voiceId: resolvedVoiceId,
      staffKeyterms,
      backgroundSound: config.background_sound || config.backgroundSound || 'office',
      fileUploadEnabled: Boolean(config.file_upload_enabled ?? (chatbot.id === 'styleflo-onboarding-flobot')),
      requireClientName: Boolean(config.require_client_name ?? config.requireClientName ?? ((id === '9825855e-d478-443f-b75c-6c0d77039ca6' || chatbot.id === '9825855e-d478-443f-b75c-6c0d77039ca6') ? true : false)),
      termsVersion: config.terms_version || config.termsVersion || '1.0',
    }, {
      headers: {
        ...corsHeaders,
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      }
    });
  } catch (err: any) {
    console.error('[Chatbot Config API] Unexpected failure:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    // Validate UUID format
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid chatbot ID format' }, { status: 400 });
    }

    const body = await request.json();
    const { name, primary_color, configuration_json, voice_enabled } = body;

    const cookieStore = await cookies();
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

    const supabase = createServerClient(supabaseUrl, anonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {}
        },
      },
    });

    let user = (await supabase.auth.getUser()).data?.user;

    // Fallback to Bearer token in Authorization header if cookies are blocked (e.g. mobile/third-party iframe)
    if (!user) {
      const authHeader = request.headers.get('Authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.replace('Bearer ', '').trim();
        const { data: userData } = await supabase.auth.getUser(token);
        if (userData?.user) {
          user = userData.user;
        }
      }
    }

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const adminClient = getSupabaseAdmin();
    const { data: profile } = await adminClient
      .from('profiles')
      .select('tenant_id, is_super_admin')
      .eq('id', user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 403 });
    }

    // Verify ownership: user must be superadmin or own the chatbot's tenant
    if (!profile.is_super_admin) {
      const { data: existingBot } = await adminClient
        .from('chatbots')
        .select('tenant_id')
        .eq('id', id)
        .single();

      if (!existingBot) {
        return NextResponse.json({ error: 'Chatbot not found' }, { status: 404 });
      }

      if (existingBot.tenant_id !== profile.tenant_id) {
        return NextResponse.json({ error: 'Forbidden: Unauthorized access to this chatbot' }, { status: 403 });
      }
    }

    let personaDecision: NamePolicyDecision = { action: 'allow', message: null, term: null };
    if (typeof name === 'string' || (configuration_json && typeof configuration_json === 'object')) {
      try {
        const { data: namedBot } = await adminClient
          .from('chatbots')
          .select('tenant_id')
          .eq('id', id)
          .maybeSingle();
        const house = await tenantIsHouse(adminClient, namedBot?.tenant_id || profile.tenant_id);
        personaDecision = await assessPersonaNames(adminClient, name, configuration_json, { house });
      } catch {
        return NextResponse.json({ error: 'Name check is unavailable.' }, { status: 503 });
      }
      if (personaDecision.action === 'block' || personaDecision.action === 'reserved' || personaDecision.action === 'emoji') {
        await recordNameDecision(adminClient, {
          context: 'persona',
          decision: personaDecision,
          value: typeof name === 'string' ? name : '',
          tenantId: profile.tenant_id,
        });
        return NextResponse.json({ error: personaDecision.message }, { status: 400 });
      }
    }

    const { data: chatbot, error: chatbotError } = await adminClient
      .from('chatbots')
      .update({
        name,
        primary_color,
        configuration_json,
        voice_enabled,
      })
      .eq('id', id)
      .select()
      .single();

    if (chatbotError) {
      console.error('[Chatbot Config PATCH API] Error updating chatbot:', chatbotError);
      const policyMessage = knownNamePolicyMessage(chatbotError.message);
      if (policyMessage) {
        return NextResponse.json({ error: policyMessage }, { status: 400 });
      }
      return NextResponse.json({ error: chatbotError.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      chatbot,
      nameReview: personaDecision.action === 'review'
        ? { action: 'review', message: personaDecision.message }
        : null,
    });
  } catch (err: any) {
    console.error('[Chatbot Config PATCH API] Unexpected failure:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    // Validate UUID format
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid chatbot ID format' }, { status: 400 });
    }

    const cookieStore = await cookies();
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

    const supabase = createServerClient(supabaseUrl, anonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {}
        },
      },
    });

    let user = (await supabase.auth.getUser()).data?.user;

    // Fallback to Bearer token in Authorization header if cookies are blocked
    if (!user) {
      const authHeader = request.headers.get('Authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.replace('Bearer ', '').trim();
        const { data: userData } = await supabase.auth.getUser(token);
        if (userData?.user) {
          user = userData.user;
        }
      }
    }

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const adminClient = getSupabaseAdmin();
    const { data: profile } = await adminClient
      .from('profiles')
      .select('tenant_id, is_super_admin')
      .eq('id', user.id)
      .single();

    if (!profile) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 403 });
    }

    if (!profile.is_super_admin) {
      const { data: existingBot } = await adminClient
        .from('chatbots')
        .select('tenant_id')
        .eq('id', id)
        .single();

      if (!existingBot) {
        return NextResponse.json({ error: 'Chatbot not found' }, { status: 404 });
      }

      if (existingBot.tenant_id !== profile.tenant_id) {
        return NextResponse.json({ error: 'Forbidden: Unauthorized access to this chatbot' }, { status: 403 });
      }
    }

    const { error: deleteError } = await adminClient
      .from('chatbots')
      .delete()
      .eq('id', id);

    if (deleteError) {
      console.error('[Chatbot Config DELETE API] Error deleting chatbot:', deleteError);
      return NextResponse.json({ error: deleteError.message }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('[Chatbot Config DELETE API] Unexpected failure:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
