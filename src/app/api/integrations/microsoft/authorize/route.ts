import { NextRequest, NextResponse } from 'next/server';
import { publicAppPath } from '@/lib/env/public-app-url';
import { requireUser } from '@/lib/auth/require-superadmin';
import { signOAuthState } from '@/lib/auth/oauth-state';
import { calendarConnectAllowed } from '@/lib/auth/oauth-callback-guard';
import { createAdminClient } from '@/utils/supabase-admin';

export async function GET(request: NextRequest) {
  try {
    const auth = await requireUser(request);
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const staffId = searchParams.get('staffId');
    const popup = searchParams.get('popup') === '1';
    const appUrl = publicAppPath('');
    const supabase = createAdminClient();

    const { data: profile } = await supabase
      .from('profiles')
      .select('tenant_id, is_super_admin')
      .eq('id', auth.userId)
      .single();

    if (!profile?.tenant_id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const connectAllowed = await calendarConnectAllowed(auth.userId, String(profile.tenant_id), staffId);
    if (!connectAllowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (!profile.is_super_admin) {
      const { getTenantEffectiveLimit, getTenantChannelFlags } = await import('@/lib/entitlements');
      const [channelFlags, effectiveLimit] = await Promise.all([
        getTenantChannelFlags(profile.tenant_id),
        getTenantEffectiveLimit(profile.tenant_id, 'microsoft_calendar'),
      ]);

      if (!channelFlags.has_microsoft_calendar && (!effectiveLimit || effectiveLimit <= 0)) {
        return NextResponse.redirect(`${appUrl}/dashboard?tab=scheduling&error=microsoft_calendar_addon_required`);
      }
    }

    const state = signOAuthState({
      userId: auth.userId,
      tenantId: String(profile.tenant_id),
      staffId: staffId || null,
      popup,
    });
    if (!state) {
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const { resolveMicrosoftOAuthClientId } = await import('@/lib/integrations/microsoft-oauth-config');
    const clientId = resolveMicrosoftOAuthClientId();
    if (!clientId) {
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }
    const redirectUri = `${appUrl}/api/integrations/microsoft/callback`;
    const scopes = encodeURIComponent('openid profile offline_access https://graph.microsoft.com/Calendars.ReadWrite https://graph.microsoft.com/User.Read');

    const authorizeUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=${clientId}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&response_mode=query&scope=${scopes}&state=${encodeURIComponent(state)}&prompt=consent`;

    return NextResponse.redirect(authorizeUrl);
  } catch (err: unknown) {
    console.error('Error generating Microsoft OAuth URL:', err);
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
