import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/entitlements';

/**
 * STYL-475 will wire automatic voice pack purchases. Until then, omit the auto top-up line from emails.
 */
export function isVoiceAutoTopupExecutionAvailable(): boolean {
  return false;
}

export async function shouldOfferVoiceAutoTopupInEmail(
  tenantId: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<boolean> {
  if (!isVoiceAutoTopupExecutionAvailable()) return false;

  const { data, error } = await supabase
    .from('tenants')
    .select('voice_auto_topup')
    .eq('id', tenantId)
    .maybeSingle();

  if (error || !data) return false;
  return data.voice_auto_topup !== true;
}