import { sendSystemEmail } from '@/lib/email/system/send-system-email';
import { WHATSAPP_REPLIES_BLOCKED } from '@/lib/email/system/templates/whatsapp';
import { loadAccountEmailContext } from '@/lib/email/system/triggers/batch2/account';

export const WHATSAPP_ADDON_ID = 'whatsapp_addon';

export type WhatsAppReplyGateReason = 'allowed' | 'addon_inactive' | 'account_not_connected';

export type WhatsAppReplyGateResult = {
  allowed: boolean;
  reason: WhatsAppReplyGateReason;
};

type GateClient = { from: (table: string) => any };

export async function tenantHasActiveWhatsAppAddon(
  tenantId: string,
  supabase: GateClient,
): Promise<boolean> {
  const { data, error } = await supabase
    .from('tenant_active_addons')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('addon_catalog_id', WHATSAPP_ADDON_ID)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();

  if (error) {
    console.warn('[WhatsApp] Bolt-on lookup failed', { tenantId });
    return false;
  }
  return Boolean(data?.id);
}

export async function evaluateWhatsAppReplyGate(
  input: { tenantId: string; accountStatus: string | undefined },
  supabase: GateClient,
): Promise<WhatsAppReplyGateResult> {
  if ((input.accountStatus || '').trim() !== 'connected') {
    return { allowed: false, reason: 'account_not_connected' };
  }

  const hasAddon = await tenantHasActiveWhatsAppAddon(input.tenantId, supabase);
  if (!hasAddon) {
    return { allowed: false, reason: 'addon_inactive' };
  }

  return { allowed: true, reason: 'allowed' };
}

export function logWhatsAppReplyBlocked(tenantId: string, reason: WhatsAppReplyGateReason): void {
  console.warn('[Meta Webhook] WhatsApp AI reply skipped', { tenantId, reason });
}

/**
 * Email the business at most once that WhatsApp AI replies are paused
 * because the bolt-on is inactive or the account is not connected.
 */
export async function notifyWhatsAppRepliesBlockedOnce(
  tenantId: string,
  reason: WhatsAppReplyGateReason,
): Promise<void> {
  if (reason === 'allowed') return;

  const account = await loadAccountEmailContext(tenantId);
  if (!account.ok) {
    console.warn('[WhatsApp] Could not notify business about blocked replies', { tenantId, reason });
    return;
  }

  const result = await sendSystemEmail({
    templateKey: WHATSAPP_REPLIES_BLOCKED,
    tenantId,
    to: account.account.email,
    idempotencyKey: `whatsapp:gate:${tenantId}`,
    data: {
      businessName: account.account.businessName,
      billingUrl: account.account.billingUrl,
      reason,
    },
  });

  if (!result.ok) {
    console.warn('[WhatsApp] Blocked-reply notice was not sent', { tenantId, reason, code: result.code });
  }
}
