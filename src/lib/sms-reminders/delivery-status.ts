import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { extractTwilioWebhookParams, verifyTwilioWebhookRequest } from '@/lib/env/twilio-webhook-auth';
import { recordSmsOptOut, type SmsOptOutReason } from '@/lib/sms/sms-opt-out';
import { createAdminClient } from '@/utils/supabase-admin';
import { normaliseUkMobile } from '@/lib/sms-reminders/uk-mobile';

export const TWILIO_DELIVERY_STATUSES = ['queued', 'sent', 'delivered', 'undelivered', 'failed'] as const;
export type TwilioDeliveryStatus = (typeof TWILIO_DELIVERY_STATUSES)[number];

const DELIVERY_RANK: Record<TwilioDeliveryStatus, number> = {
  queued: 1,
  sent: 2,
  delivered: 3,
  undelivered: 4,
  failed: 4,
};

type ReminderDeliveryRow = {
  id: string;
  tenant_id: string;
  status: string;
  twilio_delivery_status: string | null;
  appointments?: { customer_phone?: string | null } | { customer_phone?: string | null }[] | null;
};

export type ReminderStatusHandlerOptions = {
  env?: NodeJS.ProcessEnv;
  admin?: SupabaseClient;
  recordSmsOptOut?: (tenantId: string, phoneE164: string, reason: SmsOptOutReason) => Promise<boolean>;
};

/**
 * A later callback must not walk a message backwards (delivered stays delivered;
 * a failure is not replaced by queued or sent).
 */
export function shouldApplyDeliveryStatus(
  current: string | null | undefined,
  next: TwilioDeliveryStatus,
): boolean {
  if (!current || !(current in DELIVERY_RANK)) return true;
  const currentStatus = current as TwilioDeliveryStatus;
  if (currentStatus === 'delivered' && (next === 'undelivered' || next === 'failed')) return false;
  if ((currentStatus === 'undelivered' || currentStatus === 'failed') && (next === 'queued' || next === 'sent')) {
    return false;
  }
  return DELIVERY_RANK[next] >= DELIVERY_RANK[currentStatus];
}

function isDeliveryStatus(value: string): value is TwilioDeliveryStatus {
  return (TWILIO_DELIVERY_STATUSES as readonly string[]).includes(value);
}

function field(params: Record<string, string>, name: string): string {
  return (params[name] || params[name.toLowerCase()] || '').trim();
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

/**
 * Twilio status callback for reminder messages at /api/webhooks/twilio/status.
 * That prefix is vendor traffic in the signed-out route sweep. The signature
 * check is still required (Playwright bypasses it). Unknown statuses and
 * unknown SIDs return 200 so Twilio does not retry.
 */
export async function handleTwilioReminderStatus(
  request: Request,
  options: ReminderStatusHandlerOptions = {},
): Promise<NextResponse> {
  const env = options.env ?? process.env;
  const twilioAuth = await verifyTwilioWebhookRequest(request, env);
  if (!twilioAuth.ok) return twilioAuth.response;

  const params = await extractTwilioWebhookParams(request);
  const messageSid = field(params, 'MessageSid');
  const messageStatus = field(params, 'MessageStatus').toLowerCase();
  const errorCode = field(params, 'ErrorCode');

  if (!messageSid || !isDeliveryStatus(messageStatus)) {
    return NextResponse.json({ ok: true, matched: false });
  }

  const admin = options.admin ?? createAdminClient();
  const { data, error } = await admin
    .from('appointment_reminders')
    .select('id, tenant_id, status, twilio_delivery_status, appointments(customer_phone)')
    .eq('twilio_message_sid', messageSid)
    .limit(1);

  if (error) {
    console.error('[SMS reminders] status lookup failed', error.message);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }

  const row = (data?.[0] ?? null) as ReminderDeliveryRow | null;
  if (!row) {
    return NextResponse.json({ ok: true, matched: false });
  }

  let applied = false;
  if (shouldApplyDeliveryStatus(row.twilio_delivery_status, messageStatus)) {
    const patch: Record<string, string> = {
      twilio_delivery_status: messageStatus,
      updated_at: new Date().toISOString(),
    };
    const failure = messageStatus === 'undelivered' || messageStatus === 'failed';
    if (failure) {
      if (row.status !== 'skipped') {
        patch.status = 'failed';
        patch.error_code = errorCode || 'delivery_failed';
      }
    } else if (row.status !== 'skipped' && row.status !== 'pending') {
      patch.status = 'sent';
    }

    const { error: updateError } = await admin.from('appointment_reminders').update(patch).eq('id', row.id);
    if (updateError) {
      console.error('[SMS reminders] status update failed', updateError.message);
      return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
    applied = true;
  }

  let optOutRecorded = false;
  if (errorCode === '21610') {
    const phone = normaliseUkMobile(one(row.appointments)?.customer_phone);
    if (phone) {
      const record = options.recordSmsOptOut ?? recordSmsOptOut;
      optOutRecorded = await record(row.tenant_id, phone, 'twilio_21610');
    }
  }

  return NextResponse.json({
    ok: true,
    matched: true,
    applied,
    deliveryStatus: messageStatus,
    optOutRecorded,
  });
}
