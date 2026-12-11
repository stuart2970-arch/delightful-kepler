import { NextRequest } from 'next/server';
import { handleTwilioReminderStatus } from '@/lib/sms-reminders/delivery-status';

export const dynamic = 'force-dynamic';

/**
 * POST /api/webhooks/twilio/status
 *
 * Twilio statusCallback for appointment reminder SMS. The signature is checked
 * with the same helper as the inbound SMS webhook. There is no Cloud Scheduler
 * job for this route: Twilio calls it per message. Unknown SIDs still return
 * 200 so Twilio does not retry them.
 */
export async function POST(request: NextRequest) {
  return handleTwilioReminderStatus(request);
}
