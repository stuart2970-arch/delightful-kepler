/**
 * Strict WhatsApp inbound tenant resolution (WA-1).
 * The receiving Meta phone_number_id must match a whatsapp_accounts row.
 * There is no cross-tenant chatbot fallback and no environment access token.
 */

export type WhatsAppAccountRow = {
  tenant_id: string;
  business_token_enc: string | null;
  status: string | null;
  phone_number_id: string;
};

export type WhatsAppAccountLookup = {
  // Supabase's generated client is too deep for a structural match here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
};

export function logUnmatchedWhatsAppPhoneNumberId(phoneNumberId: string | undefined): void {
  const id = (phoneNumberId || '').trim() || 'missing';
  console.warn('[Meta Webhook] Unmatched WhatsApp phone_number_id; no AI reply and no tenant writes', {
    phoneNumberId: id,
  });
}

export async function findWhatsAppAccountByPhoneNumberId(
  supabaseAdmin: WhatsAppAccountLookup,
  phoneNumberId: string | undefined,
): Promise<WhatsAppAccountRow | null> {
  const id = (phoneNumberId || '').trim();
  if (!id) return null;

  const { data, error } = await supabaseAdmin
    .from('whatsapp_accounts')
    .select('tenant_id, business_token_enc, status, phone_number_id')
    .eq('phone_number_id', id)
    .maybeSingle();

  if (error) {
    console.warn('[Meta Webhook] WhatsApp account lookup failed', { phoneNumberId: id });
    return null;
  }

  if (!data?.tenant_id) return null;
  return data;
}

/**
 * WhatsApp Cloud API token for the owning business only.
 * Chatbot, tenant, and environment tokens are not used.
 */
export function resolveWhatsAppBusinessAccessToken(decryptedBusinessToken: string | undefined): string | undefined {
  const token = (decryptedBusinessToken || '').trim();
  return token || undefined;
}
