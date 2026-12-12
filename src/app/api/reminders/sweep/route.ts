import { NextRequest, NextResponse } from 'next/server';
import { isInternalCronRequest } from '@/lib/telephony/release-vendors';
import { runSmsReminderSweep } from '@/lib/sms-reminders/sweep';

export const dynamic = 'force-dynamic';

/**
 * POST /api/reminders/sweep
 *
 * Secured with the same Bearer CRON_SECRET as the other Cloud Scheduler routes
 * (`isInternalCronRequest`). SMS_REMINDERS_ENABLED must be the string "true"
 * or the handler returns without sending. Production sets "false".
 *
 * Do not create the Cloud Scheduler job in this repo. The staging job to add
 * by hand is documented in docs/sms-reminders.md. Production stays unwired
 * until Stuart says yes. A repeated tick is safe: each reminder is claimed
 * before it is sent.
 */
export async function POST(request: NextRequest) {
  if (!isInternalCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runSmsReminderSweep();
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[SMS reminders] sweep failed', error instanceof Error ? error.message : 'error');
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
