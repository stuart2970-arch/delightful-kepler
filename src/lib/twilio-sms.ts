import twilio from 'twilio';
import { createAdminClient } from '@/lib/entitlements';
import { checkSmsAllowance, countSmsSegments, recordOutboundSmsUsage } from '@/lib/sms/sms-allowance';
import { toGsm7 } from '@/lib/sms/gsm7';

export interface OutboundSmsPayload {
  from: string;
  to: string;
  body: string;
  region?: string; // Optional: 'us1' or 'ie1' to handle regional routing
  /** Twilio delivery callback. Reminders set this; other sends omit it. */
  statusCallback?: string;
}

export type OutboundSmsMetering = {
  tenantId: string;
  description?: string;
  /** When true, block send if checkSmsAllowance fails (booking reminders). AI replies must not set this. */
  enforceAllowance?: boolean;
};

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
};

/**
 * Send an outbound SMS directly via Twilio SDK (bypassing external gateways).
 * When tenantId is supplied, segments are metered against the SMS allowance after a successful send.
 */
export async function sendDirectTwilioSms(
  payload: OutboundSmsPayload,
  metering?: OutboundSmsMetering,
  deps?: TwilioSmsSendDeps,
): Promise<{
  success: boolean;
  messageSid?: string;
  segments?: number;
  error?: string;
  allowanceBlocked?: boolean;
  allowanceReason?: string;
}> {
  const { from, to, body, region } = payload;

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;

  if (!accountSid || !authToken) {
    console.error('[Twilio SMS] Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN environment variables');
    return { success: false, error: 'Twilio credentials not configured' };
  }

  const normalisedBody = toGsm7(body);
  const estimatedSegments = countSmsSegments(normalisedBody);

  const admin = deps?.adminClient ?? createAdminClient();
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
      (async (input) => {
        const clientOpts: { region?: string } = {};
        if (region) {
          clientOpts.region = region;
        }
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

    console.log(`[Twilio SMS] Successfully sent SMS to ${to}. Message SID: ${message.sid}`);
    return { success: true, messageSid: message.sid, segments: billedSegments };
  } catch (error: any) {
    console.error('[Twilio SMS] Failed to send direct SMS:', error);
    return { success: false, error: error.message || 'Twilio transmission failed' };
  }
}