import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { runVapiCallDeleteSweep } from '@/lib/voice/vapi-call-delete-sweep';
import { isVapiCallDeleteSweepAuthorized } from '@/lib/voice/vapi-call-delete-sweep-auth';

export const dynamic = 'force-dynamic';

function getSupabaseAdmin() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing Supabase service role key');
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Daily Vapi call retention sweep. Scheduler calls POST with
 * `Authorization: Bearer ${VAPI_CALL_DELETE_SWEEP_SECRET}`.
 * Deletes Vapi calls we have already ingested (metered rows still in Vapi).
 */
export async function POST(req: Request) {
  if (!isVapiCallDeleteSweepAuthorized(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const admin = getSupabaseAdmin();
    const sweep = await runVapiCallDeleteSweep(admin);
    const status = sweep.failed > 0 ? 500 : 200;
    return NextResponse.json({ success: status === 200, ...sweep }, { status });
  } catch (err) {
    console.error('[Vapi Call Delete Sweep] failed', {
      message: err instanceof Error ? err.message : 'sweep failed',
    });
    return NextResponse.json({ error: 'Vapi call delete sweep failed' }, { status: 500 });
  }
}