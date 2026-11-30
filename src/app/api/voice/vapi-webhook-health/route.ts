import { NextResponse } from 'next/server';
import { auditVapiWebhookConfig } from '@/lib/voice/vapi-webhook-health';
import { isVapiWebhookHealthAuthorized } from '@/lib/voice/vapi-webhook-health-auth';

export const dynamic = 'force-dynamic';

/**
 * Ops health endpoint for Vapi phone numbers and assistants.
 * Scheduler or monitor: `Authorization: Bearer ${VAPI_WEBHOOK_HEALTH_SECRET}`.
 */
export async function GET(req: Request) {
  if (!isVapiWebhookHealthAuthorized(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const issues = await auditVapiWebhookConfig();
  const healthy = issues.length === 0;
  return NextResponse.json({
    success: true,
    healthy,
    issueCount: issues.length,
    issues,
  }, { status: healthy ? 200 : 503 });
}