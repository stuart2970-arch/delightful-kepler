import { getVapiPrivateKey } from '@/lib/env/vapi-config';
import { deleteVapiCallWithRetry, markVapiCallDeleted } from '@/lib/voice/vapi-call-delete';
import type { SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_BATCH = 50;

export type VapiCallDeleteSweepResult = {
  examined: number;
  deleted: number;
  failed: number;
  skipped: number;
};

export async function runVapiCallDeleteSweep(
  admin: SupabaseClient,
  options?: {
    batchSize?: number;
    apiKey?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<VapiCallDeleteSweepResult> {
  const batchSize = options?.batchSize ?? DEFAULT_BATCH;
  const apiKey = options?.apiKey ?? getVapiPrivateKey();
  const fetchImpl = options?.fetchImpl;
  const result: VapiCallDeleteSweepResult = { examined: 0, deleted: 0, failed: 0, skipped: 0 };

  if (!apiKey.trim()) {
    console.warn('[Vapi Call Delete Sweep] Skipped: Vapi private API key is not configured.');
    return result;
  }

  const { data, error } = await admin
    .from('vapi_call_ingest')
    .select('vapi_call_id')
    .not('metered_at', 'is', null)
    .is('vapi_deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(batchSize);

  if (error) {
    console.error('[Vapi Call Delete Sweep] Query failed', { code: error.code });
    throw new Error('vapi_call_ingest query failed');
  }

  const rows = data || [];
  result.examined = rows.length;
  if (!rows.length) return result;

  for (const row of rows) {
    const callId = String(row.vapi_call_id || '').trim();
    if (!callId) {
      result.skipped += 1;
      continue;
    }
    const deleted = await deleteVapiCallWithRetry({ callId, apiKey, fetchImpl });
    await markVapiCallDeleted(admin, callId, deleted);
    if (deleted.ok) {
      result.deleted += 1;
    } else {
      result.failed += 1;
    }
  }

  return result;
}