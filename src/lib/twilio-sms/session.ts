import { randomUUID } from 'node:crypto';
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

/** New thread after the idle window — unique per tenant (STYL-461 / STYL-430 index). */
export function buildFreshSmsUserSessionId(senderE164: string): string {
  return `${buildSmsUserSessionId(senderE164)}_${randomUUID()}`;
}

function isDuplicateSessionInsertError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '23505') return true;
  const msg = (error.message || '').toLowerCase();
  return msg.includes('duplicate key') || msg.includes('conversations_tenant_session_uidx');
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
  const canonicalSessionId = buildSmsUserSessionId(params.senderE164);

  const { data: latestConversation, error: convError } = await supabase
    .from('conversations')
    .select('id, created_at, channel, caller_number, user_session_id')
    .eq('tenant_id', params.tenantId)
    .eq('chatbot_id', params.chatbotId)
    .or(
      `user_session_id.eq.${canonicalSessionId},user_session_id.like.${canonicalSessionId}_%,caller_number.eq.${params.senderE164}`,
    )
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

  const startingFreshThread = Boolean(latestConversation);
  let userSessionId = startingFreshThread
    ? buildFreshSmsUserSessionId(params.senderE164)
    : canonicalSessionId;

  const insertRow = () =>
    supabase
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

  let { data: created, error: createError } = await insertRow();

  if (isDuplicateSessionInsertError(createError) && userSessionId === canonicalSessionId) {
    userSessionId = buildFreshSmsUserSessionId(params.senderE164);
    ({ data: created, error: createError } = await insertRow());
  }

  if (createError || !created) {
    throw new Error(`SMS conversation creation failed: ${createError?.message || 'unknown'}`);
  }

  return created as SmsConversationRow;
}

export function smsConversationIdleMs(): number {
  return CHAT_CONVERSATION_IDLE_MS;
}