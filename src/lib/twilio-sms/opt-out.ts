import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { findTenantByDialledTwilioNumber } from '@/lib/telephony/tenant-by-twilio-number';

/** Twilio's default single-word opt-out keywords (long code STOP filtering). */
export const SMS_OPT_OUT_KEYWORDS = [
  'STOP',
  'STOPALL',
  'UNSUBSCRIBE',
  'CANCEL',
  'END',
  'QUIT',
  'REVOKE',
  'OPTOUT',
] as const;

/** Twilio's default single-word opt-in keywords. */
export const SMS_OPT_IN_KEYWORDS = ['START', 'UNSTOP', 'YES'] as const;

export const SMS_OPT_OUT_REASONS = ['stop', 'twilio_21610', 'manual'] as const;

export type SmsOptOutReason = (typeof SMS_OPT_OUT_REASONS)[number];
export const SMS_HELP_KEYWORDS = ['HELP'] as const;

export type SmsComplianceKeyword = 'opt_out' | 'opt_in' | 'help';

// Fixture tenant ids in seed data are not RFC versioned UUIDs, so this is the 8-4-4-4-12 shape rather than a strict UUID.
const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OPT_OUT_SET = new Set<string>(SMS_OPT_OUT_KEYWORDS);
const OPT_IN_SET = new Set<string>(SMS_OPT_IN_KEYWORDS);
const HELP_SET = new Set<string>(SMS_HELP_KEYWORDS);

export function createSmsServiceClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase environment variables are missing');
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Collapse UK national and international forms onto one E.164 key.
 * 07700 900123, 447700900123 and +447700900123 all become +447700900123.
 */
export function normaliseSmsPhone(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);

  const nationalUk = !trimmed.startsWith('+') && digits.startsWith('0');
  if (nationalUk) digits = `44${digits.slice(1)}`;

  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

/**
 * Whole-message keyword only. "STOP please" is a normal customer message.
 * REVOKE and OPTOUT are included because Twilio treats them as STOP and
 * sends its own confirmation.
 */
export function classifySmsComplianceKeyword(body: string): SmsComplianceKeyword | null {
  const word = body.trim().toUpperCase();
  if (!word || /\s/.test(word)) return null;
  if (OPT_OUT_SET.has(word)) return 'opt_out';
  if (OPT_IN_SET.has(word)) return 'opt_in';
  if (HELP_SET.has(word)) return 'help';
  return null;
}

type OptOutRow = { id: string };

async function activeOptOutIds(
  supabase: SupabaseClient,
  customerPhone: string,
  column: 'tenant_id' | 'business_phone_e164',
  value: string,
): Promise<OptOutRow[]> {
  const { data, error } = await supabase
    .from('sms_opt_outs')
    .select('id')
    .eq(column, value)
    .eq('customer_phone_e164', customerPhone)
    .is('lifted_at', null)
    .limit(1);

  if (error) {
    throw new Error(`sms opt-out lookup failed: ${error.message}`);
  }
  return data || [];
}

/**
 * True when this customer has an active opt-out for the business.
 * Pass a tenant id or the business StyleFlo number. A thrown error means
 * the list could not be read; callers must not send.
 */
export async function isSmsOptedOut(
  tenantIdOrBusinessNumber: string,
  customerPhone: string,
  supabase?: SupabaseClient,
): Promise<boolean> {
  const client = supabase || createSmsServiceClient();
  const customer = normaliseSmsPhone(customerPhone);
  const scope = (tenantIdOrBusinessNumber || '').trim();
  if (!customer || !scope) return false;

  if (TENANT_ID_RE.test(scope)) {
    const rows = await activeOptOutIds(client, customer, 'tenant_id', scope);
    return rows.length > 0;
  }

  const businessNumber = normaliseSmsPhone(scope);
  if (!businessNumber) return false;

  const byNumber = await activeOptOutIds(client, customer, 'business_phone_e164', businessNumber);
  if (byNumber.length > 0) return true;

  const tenant = await findTenantByDialledTwilioNumber(client, businessNumber);
  if (!tenant?.id) return false;

  const byTenant = await activeOptOutIds(client, customer, 'tenant_id', tenant.id);
  return byTenant.length > 0;
}

export async function recordSmsOptOut(
  supabase: SupabaseClient,
  input: {
    tenantId: string;
    businessNumber: string;
    customerPhone: string;
    reason: SmsOptOutReason;
  },
): Promise<void> {
  const businessPhone = normaliseSmsPhone(input.businessNumber);
  const customerPhone = normaliseSmsPhone(input.customerPhone);
  if (!input.tenantId || !businessPhone || !customerPhone) {
    throw new Error('SMS opt-out requires a tenant and two valid phone numbers');
  }

  const { error } = await supabase.from('sms_opt_outs').upsert(
    {
      tenant_id: input.tenantId,
      business_phone_e164: businessPhone,
      customer_phone_e164: customerPhone,
      reason: input.reason,
      lifted_at: null,
      created_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,customer_phone_e164' },
  );

  if (error) {
    throw new Error(`sms opt-out write failed: ${error.message}`);
  }
}

export async function liftSmsOptOut(
  supabase: SupabaseClient,
  input: { tenantId: string; customerPhone: string },
): Promise<void> {
  const customerPhone = normaliseSmsPhone(input.customerPhone);
  if (!input.tenantId || !customerPhone) return;

  const { error } = await supabase
    .from('sms_opt_outs')
    .update({ lifted_at: new Date().toISOString() })
    .eq('tenant_id', input.tenantId)
    .eq('customer_phone_e164', customerPhone)
    .is('lifted_at', null);

  if (error) {
    throw new Error(`sms opt-in write failed: ${error.message}`);
  }
}
