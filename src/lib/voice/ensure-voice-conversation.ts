import type { SupabaseClient } from '@supabase/supabase-js';

export type EnsureVoiceConversationParams = {
  tenantId: string;
  chatbotId: string;
  userSessionId: string;
  channel?: string;
  callerNumber?: string | null;
};

export type VoiceConversationRow = {
  id: string;
  channel?: string | null;
  caller_number?: string | null;
  voice_model_context?: string | null;
};

/**
 * Get or create the single conversation row for a tenant + call/session id (STYL-430).
 */
export async function ensureVoiceConversation(
  supabase: SupabaseClient,
  params: EnsureVoiceConversationParams,
): Promise<VoiceConversationRow | null> {
  const baseRow = {
    tenant_id: params.tenantId,
    chatbot_id: params.chatbotId,
    user_session_id: params.userSessionId,
    is_voice_call: true,
    ...(params.channel ? { channel: params.channel } : {}),
    ...(params.callerNumber ? { caller_number: params.callerNumber } : {}),
  };

  const { data: upserted, error: upsertError } = await supabase
    .from('conversations')
    .upsert(baseRow, { onConflict: 'tenant_id,user_session_id' })
    .select('id, channel, caller_number, voice_model_context')
    .maybeSingle();

  if (!upsertError && upserted?.id) {
    return upserted as VoiceConversationRow;
  }

  const { data: existing } = await supabase
    .from('conversations')
    .select('id, channel, caller_number, voice_model_context')
    .eq('tenant_id', params.tenantId)
    .eq('user_session_id', params.userSessionId)
    .maybeSingle();

  if (existing?.id) {
    if (params.channel || params.callerNumber) {
      await supabase
        .from('conversations')
        .update({
          ...(params.channel && !existing.channel ? { channel: params.channel } : {}),
          ...(params.callerNumber && !existing.caller_number ? { caller_number: params.callerNumber } : {}),
        })
        .eq('id', existing.id);
    }
    return existing as VoiceConversationRow;
  }

  const { data: inserted, error: insertError } = await supabase
    .from('conversations')
    .insert(baseRow)
    .select('id, channel, caller_number, voice_model_context')
    .maybeSingle();

  if (insertError?.code === '23505') {
    const { data: raced } = await supabase
      .from('conversations')
      .select('id, channel, caller_number, voice_model_context')
      .eq('tenant_id', params.tenantId)
      .eq('user_session_id', params.userSessionId)
      .maybeSingle();
    return (raced as VoiceConversationRow) || null;
  }

  return (inserted as VoiceConversationRow) || null;
}