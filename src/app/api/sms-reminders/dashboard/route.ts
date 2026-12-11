import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/require-superadmin';
import { createAdminClient } from '@/lib/entitlements';
import { loadSmsReminderDashboard } from '@/lib/sms-reminders/load-dashboard-summary';

export const dynamic = 'force-dynamic';

/**
 * Read-only SMS reminder summary for the signed-in business.
 * The dashboard card uses this. It does not send texts or change settings.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if (!auth.ok) return auth.response;

  const admin = createAdminClient();
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('tenant_id')
    .eq('id', auth.userId)
    .maybeSingle();

  if (profileError || !profile?.tenant_id) {
    return NextResponse.json({ error: 'No business account was found for this user.' }, { status: 403 });
  }

  const loaded = await loadSmsReminderDashboard(profile.tenant_id, admin);
  if (!loaded.ok) {
    return NextResponse.json({ error: 'Could not load SMS reminders.' }, { status: 500 });
  }

  return NextResponse.json(loaded.summary);
}
