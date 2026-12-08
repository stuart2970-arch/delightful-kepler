import type { SupabaseClient } from '@supabase/supabase-js';

/** PostgREST filter: real customer sessions only (excludes dashboard preview chats). */
export const NON_PREVIEW_CONVERSATION_OR =
  'user_session_id.is.null,user_session_id.not.like.preview-%';

export async function countMessagesExcludingPreviewSessions(
  adminClient: SupabaseClient,
  options?: { gteCreatedAt?: string },
): Promise<number> {
  let query = adminClient
    .from('messages')
    .select('id, conversations!inner(user_session_id)', { count: 'exact', head: true })
    .or(NON_PREVIEW_CONVERSATION_OR, { foreignTable: 'conversations' });

  if (options?.gteCreatedAt) {
    query = query.gte('created_at', options.gteCreatedAt);
  }

  const { count, error } = await query;
  if (error) {
    console.error('[metrics] preview-filtered message count failed', error);
    return 0;
  }
  return count ?? 0;
}