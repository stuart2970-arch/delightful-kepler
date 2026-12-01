import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import {
  deleteVapiCallWithRetry,
  purgeSavedVapiCallAfterIngest,
} from '../src/lib/voice/vapi-call-delete';
import { runVapiCallDeleteSweep } from '../src/lib/voice/vapi-call-delete-sweep';
import { isVapiCallDeleteSweepAuthorized } from '../src/lib/voice/vapi-call-delete-sweep-auth';
import { POST as sweepPost } from '../src/app/api/voice/vapi-call-delete-sweep/route';

const root = process.cwd();
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const vapiWebhookHeaders = {
  'x-vapi-secret': process.env.VAPI_WEBHOOK_SECRET || 'test-vapi-webhook-secret',
};

test.describe('STYL-432 Vapi call delete after ingest', () => {
  test('deleteVapiCallWithRetry backs off then succeeds', async () => {
    let attempts = 0;
    const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('api.vapi.ai/call/')) {
        attempts += 1;
        if (attempts < 2) {
          return new Response('busy', { status: 503 });
        }
        return new Response('{}', { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const result = await deleteVapiCallWithRetry({
      callId: 'call-retry-432',
      apiKey: 'safe-test-vapi-private-key',
      fetchImpl: fetchImpl as typeof fetch,
      maxAttempts: 3,
    });
    expect(result.ok).toBe(true);
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  test('sweep route fails closed without authorization', async () => {
    const previous = process.env.VAPI_CALL_DELETE_SWEEP_SECRET;
    delete process.env.VAPI_CALL_DELETE_SWEEP_SECRET;
    expect(isVapiCallDeleteSweepAuthorized('Bearer anything')).toBe(false);
    const res = await sweepPost(new Request('http://localhost:3001/api/voice/vapi-call-delete-sweep', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
    }));
    expect(res.status).toBe(401);
    if (previous === undefined) delete process.env.VAPI_CALL_DELETE_SWEEP_SECRET;
    else process.env.VAPI_CALL_DELETE_SWEEP_SECRET = previous;
  });

  test('end-of-call handler invokes Vapi delete helper after a successful ingest', () => {
    const src = readFileSync(join(root, 'src/lib/voice/end-of-call-report.ts'), 'utf8');
    expect(src).toContain('purgeSavedVapiCallAfterIngest');
    expect(src).toMatch(/markIngestMetered[\s\S]*purgeSavedVapiCallAfterIngest/);
  });

  test('daily sweep deletes remaining metered rows', async () => {
    const callId = `sweep-delete-${Date.now()}`;
    await admin.from('vapi_call_ingest').upsert({
      vapi_call_id: callId,
      tenant_id: '10000000-0000-0000-0000-000000000002',
      metered_at: new Date().toISOString(),
      vapi_deleted_at: null,
      created_at: '2020-01-01T00:00:00.000Z',
    });
    const fetchImpl = async (url: string | URL | Request) => {
      if (String(url).includes(`api.vapi.ai/call/${callId}`)) {
        return new Response('{}', { status: 200 });
      }
      return new Response('[]', { status: 200 });
    };
    const sweep = await runVapiCallDeleteSweep(admin, {
      apiKey: 'safe-test-vapi-private-key',
      fetchImpl: fetchImpl as typeof fetch,
      batchSize: 50,
    });
    expect(sweep.deleted).toBeGreaterThanOrEqual(1);
    const { data: row } = await admin
      .from('vapi_call_ingest')
      .select('vapi_deleted_at')
      .eq('vapi_call_id', callId)
      .maybeSingle();
    expect(row?.vapi_deleted_at).toBeTruthy();
  });

  test('purgeSavedVapiCallAfterIngest records delete errors on the ingest row', async () => {
    const callId = `err-delete-${Date.now()}`;
    await admin.from('vapi_call_ingest').insert({
      vapi_call_id: callId,
      tenant_id: '10000000-0000-0000-0000-000000000002',
      metered_at: new Date().toISOString(),
    });
    await purgeSavedVapiCallAfterIngest({
      admin,
      callId,
      apiKey: 'safe-test-vapi-private-key',
      fetchImpl: (async () => new Response('nope', { status: 503 })) as typeof fetch,
    });
    const { data: row } = await admin
      .from('vapi_call_ingest')
      .select('vapi_delete_error, vapi_deleted_at')
      .eq('vapi_call_id', callId)
      .maybeSingle();
    expect(row?.vapi_deleted_at).toBeNull();
    expect(row?.vapi_delete_error).toBeTruthy();
  });
});