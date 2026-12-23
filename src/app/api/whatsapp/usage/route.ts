import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/require-superadmin';
import { createAdminClient } from '@/lib/entitlements';
import { loadTenantWhatsAppAllowance, whatsappCapacityAlert } from '@/lib/whatsapp/whatsapp-allowance';
import { tenantHasActiveWhatsAppAddon } from '@/lib/whatsapp/whatsapp-reply-gate';
import { whatsappRunOutNotice } from '@/lib/whatsapp/whatsapp-runout';

export const dynamic = 'force-dynamic';

/**
 * Read-only WhatsApp message usage for the signed-in business.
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

  const tenantId = profile.tenant_id as string;
  const [allowance, hasAddon, accountRead] = await Promise.all([
    loadTenantWhatsAppAllowance(tenantId, admin),
    tenantHasActiveWhatsAppAddon(tenantId, admin),
    admin
      .from('whatsapp_accounts')
      .select('status')
      .eq('tenant_id', tenantId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (!allowance.ok) {
    return NextResponse.json({ error: 'Could not load WhatsApp usage.' }, { status: 500 });
  }

  const alert = whatsappCapacityAlert(allowance.balance);
  return NextResponse.json({
    used: allowance.balance.consumed,
    remaining: allowance.balance.remaining,
    allocated: allowance.balance.allocated,
    packs: allowance.balance.packAllocated,
    monthlyAllowance: allowance.balance.monthlyAllocated,
    alertLevel: alert?.alertLevel || 'none',
    percentUsed: alert?.percentUsed || 0,
    runOut: whatsappRunOutNotice(allowance.balance),
    addonActive: hasAddon,
    accountStatus: accountRead.data?.status || null,
  });
}
