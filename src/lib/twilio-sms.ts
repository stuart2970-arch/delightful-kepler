import type { SupabaseClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import { createAdminClient } from '@/lib/entitlements';
import { checkSmsAllowance, countSmsSegments, recordOutboundSmsUsage } from '@/lib/sms/sms-allowance';
import { findTenantByDialledTwilioNumber } from '@/lib/telephony/tenant-by-twilio-number';
import { isSmsOptedOut, recordSmsOptOut } from '@/lib/twilio-sms/opt-out';
import { toGsm7 } from '@/lib/sms/gsm7';

export interface OutboundSmsPayload {
  from: string;
  to: string;
  body: string;
  region?: string; // Optional: 'us1' or 'ie1' to handle regional routing
  /** Business that owns the From number. Used so a number change still honours an opt-out. */
  tenantId?: string;
  /** Twilio delivery callback. Reminders set this; other sends omit it. */
  statusCallback?: string;
}

export type OutboundSmsMetering = {
  tenantId: string;
  description?: string;
  /** When true, block send if checkSmsAllowance fails (booking reminders). AI replies must not set this. */
  enforceAllowance?: boolean;
};

export type OutboundSmsSkipReason = 'sms_opt_out' | 'twilio_21610' | 'opt_out_check_failed';

export interface OutboundSmsResult {
  success: boolean;
  messageSid?: string;
  segments?: number;
  error?: string;
  skipped?: boolean;
  reason?: OutboundSmsSkipReason;
  allowanceBlocked?: boolean;
  allowanceReason?: string;
}

export type TwilioSmsSendDeps = {
  createMessage?: (input: {
    from: string;
    to: string;
    body: string;
    statusCallback?: string;
  }) => Promise<{ sid: string; numSegments?: string | number }>;
  checkAllowance?: typeof checkSmsAllowance;
  recordUsage?: typeof recordOutboundSmsUsage;
  adminClient?: ReturnType<typeof createAdminClient>;
  supabase?: SupabaseClient;
};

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
 * Opted-out customers are skipped before Twilio is called and before the allowance is metered.
 * A 21610 response (recipient unsubscribed) is stored so the next reminder is skipped too.
 * When tenantId is supplied, segments are metered against the SMS allowance after a successful send.
 */
export async function sendDirectTwilioSms(
  payload: OutboundSmsPayload,
  metering?: OutboundSmsMetering,
  deps?: TwilioSmsSendDeps,
): Promise<OutboundSmsResult> {
  const from = payload.from?.trim() || '';
  const to = payload.to?.trim() || '';
  const region = payload.region;
  const normalisedBody = toGsm7(payload.body || '');

  if (!from || !to || !normalisedBody) {
    return { success: false, error: 'From, to, and body are required' };
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) {
    console.error('[Twilio SMS] Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN environment variables');
    return { success: false, error: 'Twilio credentials not configured' };
  }

  const tenantId = metering?.tenantId || payload.tenantId;
  let supabase: SupabaseClient;
  try {
    supabase = deps?.supabase || deps?.adminClient || createAdminClient();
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
    const optedOutByTenant = tenantId ? await isSmsOptedOut(tenantId, to, supabase) : false;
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

  const estimatedSegments = countSmsSegments(normalisedBody);
  const admin = deps?.adminClient ?? supabase;
  const checkFn = deps?.checkAllowance ?? checkSmsAllowance;
  const recordFn = deps?.recordUsage ?? recordOutboundSmsUsage;

  if (metering?.tenantId && metering.enforceAllowance) {
    const allowance = await checkFn(metering.tenantId, estimatedSegments, admin);
    if (!allowance.allowed) {
      return {
        success: false,
        allowanceBlocked: true,
        allowanceReason: allowance.reason,
        error: allowance.reason || 'No texts left',
        segments: estimatedSegments,
      };
    }
  }

  try {
    const createMessage =
      deps?.createMessage ??
      (async (input: { from: string; to: string; body: string; statusCallback?: string }) => {
        const clientOpts: { region?: string } = {};
        if (region) clientOpts.region = region;
        const client = twilio(accountSid, authToken, clientOpts);
        const message = await client.messages.create(input);
        return { sid: message.sid, numSegments: message.numSegments };
      });

    const message = await createMessage({
      from,
      to,
      body: normalisedBody,
      ...(payload.statusCallback ? { statusCallback: payload.statusCallback } : {}),
    });
    const segmentsFromTwilio = Number(message.numSegments);
    const billedSegments =
      Number.isFinite(segmentsFromTwilio) && segmentsFromTwilio > 0 ? segmentsFromTwilio : estimatedSegments;

    if (metering?.tenantId && billedSegments > 0) {
      const logged = await recordFn(
        admin,
        metering.tenantId,
        billedSegments,
        metering.description || `SMS to ${to.replace(/\d(?=\d{4})/g, '*')}`,
        normalisedBody,
      );
      if (!logged) {
        console.error('[Twilio SMS] Metering failed after successful Twilio send', {
          tenantId: metering.tenantId,
          segments: billedSegments,
        });
      }
    }

    console.log(`[Twilio SMS] Successfully sent SMS to ***${phoneTail(to)}. Message SID: ${message.sid}`);
    return { success: true, messageSid: message.sid, segments: billedSegments };
  } catch (error: unknown) {
    if (isTwilioUnsubscribedError(error)) {
      try {
        await rememberTwilioOptOut(supabase, { ...payload, from, to, tenantId });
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
