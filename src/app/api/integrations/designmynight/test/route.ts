import { NextResponse } from 'next/server';
import { consumeTenantOutboundLimit } from '@/lib/security/safe-outbound';
import {
  probeDesignMyNightConnection,
  resolveIntegrationTenant,
  trimToLength,
} from '@/lib/integrations/designmynight-dashboard';

export const dynamic = 'force-dynamic';

/**
 * Test connection always returns HTTP 200 with `{ ok: true | false }`.
 * DesignMyNight 401/403 must not become our 401 — that would sign the dashboard out.
 */
export async function POST(request: Request) {
  try {
    const auth = await resolveIntegrationTenant(request, ['owner', 'admin']);
    if (!auth.ok) return auth.response;

    if (!consumeTenantOutboundLimit(auth.tenantId, request)) {
      return NextResponse.json(
        { ok: false, error: 'Too many requests. Try again shortly.' },
        { status: 429 },
      );
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = await request.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = {};
    }

    const venueId = trimToLength(body.venueId ?? body.venue_id, 'Venue ID', 128, false);
    const appId = trimToLength(body.appId ?? body.app_id, 'App ID', 256, false);
    const apiKey = trimToLength(body.apiKey ?? body.api_key, 'API key', 512, false);
    if (!venueId.ok) return NextResponse.json({ ok: false, error: venueId.error });
    if (!appId.ok) return NextResponse.json({ ok: false, error: appId.error });
    if (!apiKey.ok) return NextResponse.json({ ok: false, error: apiKey.error });

    const result = await probeDesignMyNightConnection({
      tenantId: auth.tenantId,
      venueId: venueId.value,
      appId: appId.value,
      apiKey: apiKey.value,
    });

    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error, code: result.code });
    }
    return NextResponse.json({ ok: true, venueId: result.venueId });
  } catch (error: unknown) {
    console.error('[DesignMyNight] POST test error:', error);
    return NextResponse.json({
      ok: false,
      error: 'Could not test the DesignMyNight connection.',
    });
  }
}
