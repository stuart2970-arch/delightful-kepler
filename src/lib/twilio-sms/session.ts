import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CHAT_CONVERSATION_IDLE_MS,
  shouldStartNewConversationSession,
} from '@/lib/chat/conversation-metering';

export const SMS_CHANNEL = 'sms' as const;

export function buildSmsUserSessionId(senderE164: string): string {
  const digits = senderE164.replace(/[^\d+]/g, '');
  return `twilio_sms_${digits || 'unknown'}`;
}

type EnsureSmsConversationParams = {
  tenantId: string;
  chatbotId: string;
  senderE164: string;
  nowMs?: number;
};

export type SmsConversationRow = {
  id: string;
  channel?: string | null;
  caller_number?: string | null;
};

/**
 * Reuses the active SMS thread while the customer has messaged within the last 30 minutes
 * (same idle window as web chat). Older threads stay in the database but are not loaded into
 * the model context.
 */
export async function ensureSmsConversation(
  supabase: SupabaseClient,
  params: EnsureSmsConversationParams,
): Promise<SmsConversationRow> {
  const nowMs = params.nowMs ?? Date.now();
  const userSessionId = buildSmsUserSessionId(params.senderE164);

  const { data: latestConversation, error: convError } = await supabase
    .from('conversations')
    .select('id, created_at, channel, caller_number')
    .eq('tenant_id', params.tenantId)
    .eq('chatbot_id', params.chatbotId)
    .eq('user_session_id', userSessionId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (convError) {
    throw new Error(`SMS conversation lookup failed: ${convError.message}`);
  }

  let reuseId: string | null = latestConversation?.id ?? null;
  if (reuseId) {
    const { data: lastMessage, error: lastMsgError } = await supabase
      .from('messages')
      .select('created_at')
      .eq('conversation_id', reuseId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lastMsgError) {
      throw new Error(`SMS conversation activity lookup failed: ${lastMsgError.message}`);
    }

    const lastActivity = lastMessage?.created_at || latestConversation?.created_at;
    if (shouldStartNewConversationSession(lastActivity, nowMs)) {
      reuseId = null;
    }
  }

  if (reuseId) {
    if (latestConversation?.channel !== SMS_CHANNEL || !latestConversation?.caller_number) {
      await supabase
        .from('conversations')
        .update({
          ...(latestConversation?.channel !== SMS_CHANNEL ? { channel: SMS_CHANNEL } : {}),
          ...(latestConversation?.caller_number ? {} : { caller_number: params.senderE164 }),
        })
        .eq('id', reuseId);
    }
    return { id: reuseId, channel: SMS_CHANNEL, caller_number: params.senderE164 };
  }

  const { data: created, error: createError } = await supabase
    .from('conversations')
    .insert({
      tenant_id: params.tenantId,
      chatbot_id: params.chatbotId,
      user_session_id: userSessionId,
      channel: SMS_CHANNEL,
      caller_number: params.senderE164,
    })
    .select('id, channel, caller_number')
    .single();

  if (createError || !created) {
    throw new Error(`SMS conversation creation failed: ${createError?.message || 'unknown'}`);
  }

  return created as SmsConversationRow;
}

export function smsConversationIdleMs(): number {
  return CHAT_CONVERSATION_IDLE_MS;
}