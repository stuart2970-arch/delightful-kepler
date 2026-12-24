import { NextResponse } from 'next/server';
import {
  disconnectDesignMyNight,
  isDesignMyNightError,
  saveDesignMyNightConnection,
} from '@/lib/designmynight';
import {
  dashboardStatusHasSecrets,
  enableDesignMyNightBookingMode,
  getDesignMyNightServiceRoleClient,
  loadDashboardStatus,
  resetDesignMyNightBookingModeIfActive,
  resolveIntegrationTenant,
  resolveSaveCredentials,
  toDashboardStatus,
  userFacingDesignMyNightError,
} from '@/lib/integrations/designmynight-dashboard';

export const dynamic = 'force-dynamic';

function jsonStatus(payload: ReturnType<typeof toDashboardStatus>, extra?: Record<string, unknown>) {
  const body = { ...payload, ...extra };
  if (dashboardStatusHasSecrets(body)) {
    return NextResponse.json({ error: 'Refusing to return credentials' }, { status: 500 });
  }
  return NextResponse.json(body);
}

export async function GET(request: Request) {
  try {
    const auth = await resolveIntegrationTenant(request, ['owner', 'admin', 'member']);
    if (!auth.ok) return auth.response;
    const status = await loadDashboardStatus(auth.tenantId);
    return jsonStatus(status);
  } catch (error: unknown) {
    console.error('[DesignMyNight] GET status error:', error);
    const mapped = userFacingDesignMyNightError(error);
    return NextResponse.json({ error: mapped.error }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const auth = await resolveIntegrationTenant(request, ['owner', 'admin']);
    if (!auth.ok) return auth.response;

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const resolved = await resolveSaveCredentials(auth.tenantId, body);
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    }

    const publicStatus = await saveDesignMyNightConnection(auth.tenantId, {
      venueId: resolved.fields.venueId,
      appId: resolved.fields.appId,
      apiKey: resolved.fields.apiKey,
      defaultBookingType: resolved.fields.defaultBookingType,
      enabled: resolved.fields.enabled,
    });

    const db = getDesignMyNightServiceRoleClient();
    if (resolved.fields.enabled) {
      await enableDesignMyNightBookingMode(db, auth.tenantId);
    } else {
      await resetDesignMyNightBookingModeIfActive(db, auth.tenantId);
    }

    const status = await loadDashboardStatus(auth.tenantId);
    return jsonStatus(status, {
      success: true,
      venueId: publicStatus.venueId,
    });
  } catch (error: unknown) {
    console.error('[DesignMyNight] PUT save error:', error);
    if (isDesignMyNightError(error) && error.code === 'config') {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const mapped = userFacingDesignMyNightError(error);
    return NextResponse.json({ error: mapped.error }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await resolveIntegrationTenant(request, ['owner', 'admin']);
    if (!auth.ok) return auth.response;

    const db = getDesignMyNightServiceRoleClient();
    await disconnectDesignMyNight(auth.tenantId);
    await resetDesignMyNightBookingModeIfActive(db, auth.tenantId);

    const status = await loadDashboardStatus(auth.tenantId);
    return jsonStatus(status, { success: true });
  } catch (error: unknown) {
    console.error('[DesignMyNight] DELETE disconnect error:', error);
    const mapped = userFacingDesignMyNightError(error);
    return NextResponse.json({ error: mapped.error }, { status: 500 });
  }
}
