import type { SupabaseClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import { findTenantByDialledTwilioNumber } from '@/lib/telephony/tenant-by-twilio-number';
import {
  createSmsServiceClient,
  isSmsOptedOut,
  recordSmsOptOut,
} from '@/lib/twilio-sms/opt-out';

export interface OutboundSmsPayload {
  from: string;
  to: string;
  body: string;
  region?: string; // Optional: 'us1' or 'ie1' to handle regional routing
  /** Business that owns the From number. Used so a number change still honours an opt-out. */
  tenantId?: string;
}

export type OutboundSmsSkipReason = 'sms_opt_out' | 'twilio_21610' | 'opt_out_check_failed';

export interface OutboundSmsResult {
  success: boolean;
  messageSid?: string;
  error?: string;
  skipped?: boolean;
  reason?: OutboundSmsSkipReason;
}

export type OutboundSmsSender = (args: { from: string; to: string; body: string }) => Promise<{ sid: string }>;

export interface OutboundSmsDeps {
  supabase?: SupabaseClient;
  /** Test hook. Production uses the Twilio SDK. */
  createMessage?: OutboundSmsSender;
}

function phoneTail(value: string): string {
  const digits = value.replace(/\D/g, '');
  return digits.slice(-4) || '****';
}

function isTwilioUnsubscribedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: number | string }).code;
  if (Number(code) === 21610) return true;
  const message = (error as { message?: string }).message || '';
  return message.includes('21610');
}

async function defaultCreateMessage(
  args: { from: string; to: string; body: string },
  region?: string,
): Promise<{ sid: string }> {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) {
    throw new Error('Twilio credentials not configured');
  }

  const clientOpts: { region?: string } = {};
  if (region) clientOpts.region = region;
  const client = twilio(accountSid, authToken, clientOpts);
  const message = await client.messages.create(args);
  return { sid: message.sid };
}

async function rememberTwilioOptOut(
  supabase: SupabaseClient,
  payload: OutboundSmsPayload,
): Promise<void> {
  const tenantId =
    payload.tenantId || (await findTenantByDialledTwilioNumber(supabase, payload.from))?.id;
  if (!tenantId) {
    console.error('[Twilio SMS] 21610 for a number with no tenant', { fromTail: phoneTail(payload.from) });
    return;
  }
  await recordSmsOptOut(supabase, {
    tenantId,
    businessNumber: payload.from,
    customerPhone: payload.to,
    reason: 'twilio_21610',
  });
}

/**
 * Proactive SMS via the Twilio SDK.
 * Opted-out customers are skipped before Twilio is called. A 21610 response
 * (recipient unsubscribed) is stored so the next reminder is skipped too.
 */
export async function sendDirectTwilioSms(
  payload: OutboundSmsPayload,
  deps: OutboundSmsDeps = {},
): Promise<OutboundSmsResult> {
  const from = payload.from?.trim() || '';
  const to = payload.to?.trim() || '';
  const body = (payload.body || '').replace(/[*#`_-]/g, '').trim();

  if (!from || !to || !body) {
    return { success: false, error: 'From, to, and body are required' };
  }

  let supabase: SupabaseClient;
  try {
    supabase = deps.supabase || createSmsServiceClient();
  } catch {
    console.error('[Twilio SMS] Opt-out check unavailable');
    return {
      success: false,
      skipped: true,
      reason: 'opt_out_check_failed',
      error: 'Could not check SMS opt-out',
    };
  }

  try {
    const optedOutByTenant = payload.tenantId
      ? await isSmsOptedOut(payload.tenantId, to, supabase)
      : false;
    const optedOutByNumber = await isSmsOptedOut(from, to, supabase);
    if (optedOutByTenant || optedOutByNumber) {
      console.warn('[Twilio SMS] Skipped proactive SMS: customer opted out', { toTail: phoneTail(to) });
      return {
        success: false,
        skipped: true,
        reason: 'sms_opt_out',
        error: 'This customer has opted out of texts from this business.',
      };
    }
  } catch {
    console.error('[Twilio SMS] Opt-out check failed');
    return {
      success: false,
      skipped: true,
      reason: 'opt_out_check_failed',
      error: 'Could not check SMS opt-out',
    };
  }

  try {
    const createMessage = deps.createMessage || ((args) => defaultCreateMessage(args, payload.region));
    const message = await createMessage({ from, to, body });
    console.log(`[Twilio SMS] Successfully sent SMS to ***${phoneTail(to)}. Message SID: ${message.sid}`);
    return { success: true, messageSid: message.sid };
  } catch (error: unknown) {
    if (isTwilioUnsubscribedError(error)) {
      try {
        await rememberTwilioOptOut(supabase, { ...payload, from, to });
      } catch {
        console.error('[Twilio SMS] Failed to store 21610 opt-out');
      }
      return {
        success: false,
        reason: 'twilio_21610',
        error: 'Recipient has unsubscribed (Twilio 21610).',
      };
    }
    const message = error instanceof Error ? error.message : 'Twilio transmission failed';
    console.error('[Twilio SMS] Failed to send direct SMS:', message);
    return { success: false, error: message };
  }
}
