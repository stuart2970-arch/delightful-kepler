import { getVapiPrivateKey } from '@/lib/env/vapi-config';
import { fetchWithVendorTimeout } from '@/lib/telephony/provision-safety';
import type { SupabaseClient } from '@supabase/supabase-js';

export const VAPI_CALL_DELETE_MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 400;

export type VapiCallDeleteResult =
  | { ok: true; status: number }
  | { ok: false; status?: number; error: string };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function deleteVapiCallFromApi(input: {
  callId: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<VapiCallDeleteResult> {
  const apiKey = (input.apiKey || getVapiPrivateKey()).trim();
  if (!apiKey) {
    return { ok: false, error: 'Vapi private API key is not configured.' };
  }
  const fetchImpl = input.fetchImpl || fetch;
  const callId = input.callId.trim();
  if (!callId) {
    return { ok: false, error: 'Missing Vapi call id.' };
  }
  try {
    const res = await fetchWithVendorTimeout(
      fetchImpl,
      `https://api.vapi.ai/call/${encodeURIComponent(callId)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${apiKey}` }, cache: 'no-store' },
    );
    if (res.ok || res.status === 404) {
      return { ok: true, status: res.status };
    }
    const body = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: `Vapi delete failed (${res.status})${body ? `: ${body.slice(0, 120)}` : ''}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Vapi delete request failed';
    return { ok: false, error: message };
  }
}

export async function deleteVapiCallWithRetry(input: {
  callId: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
}): Promise<VapiCallDeleteResult> {
  const maxAttempts = input.maxAttempts ?? VAPI_CALL_DELETE_MAX_ATTEMPTS;
  let last: VapiCallDeleteResult = { ok: false, error: 'not attempted' };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    last = await deleteVapiCallFromApi(input);
    if (last.ok) return last;
    if (attempt < maxAttempts) {
      await delay(BASE_BACKOFF_MS * 2 ** (attempt - 1));
    }
  }
  return last;
}

export async function markVapiCallDeleted(
  admin: SupabaseClient,
  callId: string,
  result: VapiCallDeleteResult,
): Promise<void> {
  const patch = result.ok
    ? { vapi_deleted_at: new Date().toISOString(), vapi_delete_error: null }
    : { vapi_delete_error: result.error.slice(0, 500) };
  const { error } = await admin.from('vapi_call_ingest').update(patch).eq('vapi_call_id', callId);
  if (error) {
    console.error('[Vapi Call Delete] Could not update ingest row', { callId, code: error.code });
  }
}

export async function purgeSavedVapiCallAfterIngest(input: {
  admin: SupabaseClient;
  callId: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<VapiCallDeleteResult> {
  const result = await deleteVapiCallWithRetry({
    callId: input.callId,
    apiKey: input.apiKey,
    fetchImpl: input.fetchImpl,
  });
  await markVapiCallDeleted(input.admin, input.callId, result);
  if (!result.ok) {
    console.error('[Vapi Call Delete] Delete failed after ingest', {
      callId: input.callId,
      message: result.error,
    });
  }
  return result;
}