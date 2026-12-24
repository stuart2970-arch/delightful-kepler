import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { requireTenantRole, type TenantRole } from '@/lib/auth/require-tenant-role';
import {
  DESIGNMYNIGHT_BOOKING_MODE,
  DESIGNMYNIGHT_DEFAULT_BASE_URL,
  createDesignMyNightClient,
  createDesignMyNightClientForTenant,
  isDesignMyNightError,
  loadDesignMyNightConnection,
  loadDesignMyNightPublicStatus,
  type DesignMyNightPublicStatus,
} from '@/lib/designmynight';

/** Used when disconnecting DesignMyNight and the tenant was on that booking mode. */
export const DESIGNMYNIGHT_FALLBACK_BOOKING_MODE = 'single_calendar';

const MAX_VENUE_ID = 128;
const MAX_APP_ID = 256;
const MAX_API_KEY = 512;
const MAX_BOOKING_TYPE = 128;

export type DesignMyNightDashboardStatus = {
  connected: boolean;
  venueId: string | null;
  defaultBookingType: string | null;
  enabled: boolean;
  connectedAt: string | null;
  hasCredentials: boolean;
  bookingMode: string | null;
};

export type IntegrationTenantAuth =
  | { ok: true; tenantId: string; userId: string; isSuperAdmin: boolean }
  | { ok: false; response: NextResponse };

function createServiceRoleClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Supabase service role environment variables are missing');
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function getDesignMyNightServiceRoleClient(): SupabaseClient {
  return createServiceRoleClient();
}

/** Optional test/override origin. Production uses the Wave 1 default. */
export function resolveDesignMyNightBaseUrl(): string {
  const fromEnv = process.env.DESIGNMYNIGHT_API_BASE_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  if (process.env.PLAYWRIGHT_TEST === 'true') {
    return 'http://127.0.0.1:17991/v4';
  }
  return DESIGNMYNIGHT_DEFAULT_BASE_URL;
}

export function designMyNightClientOverrides(): { baseUrl: string } {
  return { baseUrl: resolveDesignMyNightBaseUrl() };
}

/**
 * Allowlist-only dashboard payload. Never spread a connection row or decrypted
 * credentials object onto the wire.
 */
export function toDashboardStatus(
  status: DesignMyNightPublicStatus | null,
  bookingMode: string | null,
): DesignMyNightDashboardStatus {
  if (!status) {
    return {
      connected: false,
      venueId: null,
      defaultBookingType: null,
      enabled: false,
      connectedAt: null,
      hasCredentials: false,
      bookingMode,
    };
  }
  return {
    connected: true,
    venueId: status.venueId,
    defaultBookingType: status.defaultBookingType,
    enabled: status.enabled,
    connectedAt: status.connectedAt,
    hasCredentials: status.hasCredentials,
    bookingMode,
  };
}

export function dashboardStatusHasSecrets(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const record = payload as Record<string, unknown>;
  const banned = ['appId', 'apiKey', 'app_id', 'api_key', 'app_id_enc', 'api_key_enc', 'Authorization'];
  return banned.some((key) => key in record);
}

export async function resolveIntegrationTenant(
  request: Request,
  roles: TenantRole[],
): Promise<IntegrationTenantAuth> {
  const auth = await requireTenantRole(request, roles);
  if (!auth.ok) return auth;
  const requested = new URL(request.url).searchParams.get('tenantId');
  if (requested && requested !== auth.tenantId && !auth.isSuperAdmin) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    };
  }
  const tenantId = auth.isSuperAdmin && requested ? requested : auth.tenantId;
  if (!tenantId) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Missing tenantId' }, { status: 400 }),
    };
  }
  return {
    ok: true,
    tenantId,
    userId: auth.userId,
    isSuperAdmin: auth.isSuperAdmin,
  };
}

export async function readTenantBookingMode(
  db: Pick<SupabaseClient, 'from'>,
  tenantId: string,
): Promise<string | null> {
  const { data, error } = await db
    .from('tenants')
    .select('booking_mode')
    .eq('id', tenantId)
    .maybeSingle();
  if (error) {
    throw error;
  }
  return typeof data?.booking_mode === 'string' ? data.booking_mode : null;
}

export async function setTenantBookingMode(
  db: Pick<SupabaseClient, 'from'>,
  tenantId: string,
  bookingMode: string,
): Promise<void> {
  const { error } = await db
    .from('tenants')
    .update({ booking_mode: bookingMode })
    .eq('id', tenantId);
  if (error) {
    throw error;
  }
}

/** When DesignMyNight is enabled, tenants.booking_mode becomes designmynight. */
export async function enableDesignMyNightBookingMode(
  db: Pick<SupabaseClient, 'from'>,
  tenantId: string,
): Promise<void> {
  await setTenantBookingMode(db, tenantId, DESIGNMYNIGHT_BOOKING_MODE);
}

/**
 * If the tenant was using DesignMyNight as its booking mode, restore the
 * default calendar mode. Other modes are left alone.
 */
export async function resetDesignMyNightBookingModeIfActive(
  db: Pick<SupabaseClient, 'from'>,
  tenantId: string,
): Promise<void> {
  const current = await readTenantBookingMode(db, tenantId);
  if (current === DESIGNMYNIGHT_BOOKING_MODE) {
    await setTenantBookingMode(db, tenantId, DESIGNMYNIGHT_FALLBACK_BOOKING_MODE);
  }
}

export async function loadDashboardStatus(tenantId: string): Promise<DesignMyNightDashboardStatus> {
  const db = createServiceRoleClient();
  const [status, bookingMode] = await Promise.all([
    loadDesignMyNightPublicStatus(tenantId),
    readTenantBookingMode(db, tenantId),
  ]);
  return toDashboardStatus(status, bookingMode);
}

export function trimToLength(
  value: unknown,
  label: string,
  maxLen: number,
  required: boolean,
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    if (required) return { ok: false, error: `${label} is required` };
    return { ok: true, value: '' };
  }
  if (typeof value !== 'string') {
    return { ok: false, error: `${label} must be a string` };
  }
  const trimmed = value.trim();
  if (required && !trimmed) {
    return { ok: false, error: `${label} is required` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${label} is too long` };
  }
  return { ok: true, value: trimmed };
}

export type SaveConnectionFields = {
  venueId: string;
  appId: string;
  apiKey: string;
  defaultBookingType: string | null;
  enabled: boolean;
};

export async function resolveSaveCredentials(
  tenantId: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; fields: SaveConnectionFields } | { ok: false; error: string; status: number }> {
  const venueId = trimToLength(body.venueId ?? body.venue_id, 'Venue ID', MAX_VENUE_ID, true);
  if (!venueId.ok) return { ok: false, error: venueId.error, status: 400 };

  const appIdIn = trimToLength(body.appId ?? body.app_id, 'App ID', MAX_APP_ID, false);
  if (!appIdIn.ok) return { ok: false, error: appIdIn.error, status: 400 };
  const apiKeyIn = trimToLength(body.apiKey ?? body.api_key, 'API key', MAX_API_KEY, false);
  if (!apiKeyIn.ok) return { ok: false, error: apiKeyIn.error, status: 400 };

  const bookingType = trimToLength(
    body.defaultBookingType ?? body.default_booking_type,
    'Default booking type',
    MAX_BOOKING_TYPE,
    false,
  );
  if (!bookingType.ok) return { ok: false, error: bookingType.error, status: 400 };

  let enabled = true;
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, error: 'enabled must be a boolean', status: 400 };
    }
    enabled = body.enabled;
  }

  let appId = appIdIn.value;
  let apiKey = apiKeyIn.value;
  if (!appId || !apiKey) {
    const existing = await loadDesignMyNightConnection(tenantId);
    if (!existing) {
      return {
        ok: false,
        error: 'App ID and API key are required to connect DesignMyNight',
        status: 400,
      };
    }
    appId = appId || existing.appId;
    apiKey = apiKey || existing.apiKey;
  }

  return {
    ok: true,
    fields: {
      venueId: venueId.value,
      appId,
      apiKey,
      defaultBookingType: bookingType.value || null,
      enabled,
    },
  };
}

export function userFacingDesignMyNightError(error: unknown): { error: string; code: string } {
  if (isDesignMyNightError(error)) {
    switch (error.code) {
      case 'auth':
        return {
          error: 'DesignMyNight rejected those credentials. Check the App ID and API key.',
          code: error.code,
        };
      case 'not_found':
        return {
          error: 'DesignMyNight could not find that venue. Check the Venue ID.',
          code: error.code,
        };
      case 'rate_limit':
        return {
          error: 'DesignMyNight rate limit exceeded. Try again in a little while.',
          code: error.code,
        };
      case 'timeout':
        return { error: 'DesignMyNight did not respond in time. Try again.', code: error.code };
      case 'network':
        return {
          error: 'Could not reach DesignMyNight. Check the connection and try again.',
          code: error.code,
        };
      case 'validation':
        return {
          error: 'DesignMyNight rejected the request. Check the Venue ID and try again.',
          code: error.code,
        };
      case 'config':
        return { error: error.message, code: error.code };
      default:
        return {
          error: 'DesignMyNight is temporarily unavailable. Try again shortly.',
          code: error.code,
        };
    }
  }
  return { error: 'Could not complete the DesignMyNight request.', code: 'unknown' };
}

export async function probeDesignMyNightConnection(input: {
  tenantId: string;
  venueId?: string;
  appId?: string;
  apiKey?: string;
}): Promise<{ ok: true; venueId: string } | { ok: false; error: string; code: string }> {
  const submittedVenue = input.venueId?.trim() || '';
  const submittedAppId = input.appId?.trim() || '';
  const submittedApiKey = input.apiKey?.trim() || '';
  const overrides = designMyNightClientOverrides();

  try {
    if (submittedAppId && submittedApiKey && submittedVenue) {
      const client = createDesignMyNightClient({
        appId: submittedAppId,
        apiKey: submittedApiKey,
        ...overrides,
      });
      const result = await client.testConnection(submittedVenue);
      return { ok: true, venueId: result.venueId };
    }

    const { client, connection } = await createDesignMyNightClientForTenant(input.tenantId, overrides);
    const venueId = submittedVenue || connection.venueId;
    if (!venueId) {
      return { ok: false, error: 'Venue ID is required', code: 'config' };
    }
    const result = await client.testConnection(venueId);
    return { ok: true, venueId: result.venueId };
  } catch (error) {
    return { ok: false, ...userFacingDesignMyNightError(error) };
  }
}
