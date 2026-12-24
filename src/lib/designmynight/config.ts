import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { decryptToken, encryptToken } from '@/lib/crypto';
import { DESIGNMYNIGHT_CONNECTIONS_TABLE } from './constants';
import { createDesignMyNightClient, type DesignMyNightClient } from './client';
import { DesignMyNightError } from './errors';
import type {
  DesignMyNightClientOptions,
  DesignMyNightConnection,
  DesignMyNightConnectionRow,
  DesignMyNightPublicStatus,
  DesignMyNightSaveConnectionInput,
} from './types';

export type DesignMyNightStore = Pick<SupabaseClient, 'from'>;

export type DesignMyNightConfigDeps = {
  db?: DesignMyNightStore;
  now?: () => Date;
};

function createServiceRoleClient(): SupabaseClient {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new DesignMyNightError('config', 'Supabase service role is not configured');
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function resolveStore(deps?: DesignMyNightConfigDeps): DesignMyNightStore {
  return deps?.db ?? createServiceRoleClient();
}

function requireTenantId(tenantId: string): string {
  const trimmed = tenantId?.trim() ?? '';
  if (!trimmed) {
    throw new DesignMyNightError('config', 'tenantId is required');
  }
  return trimmed;
}

function requireVenueId(venueId: string): string {
  const trimmed = venueId?.trim() ?? '';
  if (!trimmed) {
    throw new DesignMyNightError('config', 'DesignMyNight venue id is required');
  }
  return trimmed;
}

function requireSecret(value: string, label: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) {
    throw new DesignMyNightError('config', `${label} is required`);
  }
  return trimmed;
}

function toPublicStatus(row: DesignMyNightConnectionRow): DesignMyNightPublicStatus {
  return {
    tenantId: row.tenant_id,
    venueId: row.venue_id,
    defaultBookingType: row.default_booking_type,
    enabled: row.enabled,
    connectedAt: row.connected_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hasCredentials: Boolean(row.app_id_enc && row.api_key_enc),
  };
}

async function loadRow(
  db: DesignMyNightStore,
  tenantId: string,
): Promise<DesignMyNightConnectionRow | null> {
  const { data, error } = await db
    .from(DESIGNMYNIGHT_CONNECTIONS_TABLE)
    .select(
      'tenant_id, venue_id, app_id_enc, api_key_enc, default_booking_type, enabled, connected_at, created_at, updated_at',
    )
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (error) {
    throw new DesignMyNightError('config', 'Failed to load DesignMyNight connection', {
      cause: error,
    });
  }
  return (data as DesignMyNightConnectionRow | null) ?? null;
}

function decryptConnection(row: DesignMyNightConnectionRow): DesignMyNightConnection {
  let appId = '';
  let apiKey = '';
  try {
    appId = decryptToken(row.app_id_enc);
    apiKey = decryptToken(row.api_key_enc);
  } catch (error) {
    throw new DesignMyNightError(
      'config',
      'Failed to decrypt DesignMyNight credentials',
      { cause: error },
    );
  }
  if (!appId || !apiKey) {
    throw new DesignMyNightError('config', 'DesignMyNight credentials are missing after decrypt');
  }
  return {
    ...toPublicStatus(row),
    appId,
    apiKey,
  };
}

/**
 * Server-only: decrypts App ID and API key. Never call from a Client Component
 * and never return this object on a public API.
 */
export async function loadDesignMyNightConnection(
  tenantId: string,
  deps?: DesignMyNightConfigDeps,
): Promise<DesignMyNightConnection | null> {
  const id = requireTenantId(tenantId);
  const row = await loadRow(resolveStore(deps), id);
  if (!row) return null;
  return decryptConnection(row);
}

/** Safe for dashboard status payloads: no plaintext or ciphertext credentials. */
export async function loadDesignMyNightPublicStatus(
  tenantId: string,
  deps?: DesignMyNightConfigDeps,
): Promise<DesignMyNightPublicStatus | null> {
  const id = requireTenantId(tenantId);
  const row = await loadRow(resolveStore(deps), id);
  if (!row) return null;
  return toPublicStatus(row);
}

/**
 * Encrypts App ID and API key, then upserts the tenant connection.
 * Returns the public status only — never echoes credentials.
 */
export async function saveDesignMyNightConnection(
  tenantId: string,
  input: DesignMyNightSaveConnectionInput,
  deps?: DesignMyNightConfigDeps,
): Promise<DesignMyNightPublicStatus> {
  const id = requireTenantId(tenantId);
  const venueId = requireVenueId(input.venueId);
  const appId = requireSecret(input.appId, 'DesignMyNight App ID');
  const apiKey = requireSecret(input.apiKey, 'DesignMyNight API key');
  const now = (deps?.now ?? (() => new Date()))().toISOString();
  const db = resolveStore(deps);
  const existing = await loadRow(db, id);

  const row: DesignMyNightConnectionRow = {
    tenant_id: id,
    venue_id: venueId,
    app_id_enc: encryptToken(appId),
    api_key_enc: encryptToken(apiKey),
    default_booking_type:
      input.defaultBookingType === undefined
        ? existing?.default_booking_type ?? null
        : input.defaultBookingType?.trim() || null,
    enabled: input.enabled ?? existing?.enabled ?? true,
    connected_at: now,
    created_at: existing?.created_at ?? now,
    updated_at: now,
  };

  const { error } = await db.from(DESIGNMYNIGHT_CONNECTIONS_TABLE).upsert(row, {
    onConflict: 'tenant_id',
  });
  if (error) {
    throw new DesignMyNightError('config', 'Failed to save DesignMyNight connection', {
      cause: error,
    });
  }
  return toPublicStatus(row);
}

export async function disconnectDesignMyNight(
  tenantId: string,
  deps?: DesignMyNightConfigDeps,
): Promise<void> {
  const id = requireTenantId(tenantId);
  const { error } = await resolveStore(deps)
    .from(DESIGNMYNIGHT_CONNECTIONS_TABLE)
    .delete()
    .eq('tenant_id', id);
  if (error) {
    throw new DesignMyNightError('config', 'Failed to disconnect DesignMyNight', {
      cause: error,
    });
  }
}

export function createDesignMyNightClientFromConnection(
  connection: DesignMyNightConnection,
  options?: Omit<DesignMyNightClientOptions, 'appId' | 'apiKey'>,
): DesignMyNightClient {
  return createDesignMyNightClient({
    ...options,
    appId: connection.appId,
    apiKey: connection.apiKey,
  });
}

/**
 * Loads decrypted credentials and returns a ready client.
 * Throws when the tenant has no connection or the connection is disabled.
 */
export async function createDesignMyNightClientForTenant(
  tenantId: string,
  deps?: DesignMyNightConfigDeps & Omit<DesignMyNightClientOptions, 'appId' | 'apiKey'>,
): Promise<{ client: DesignMyNightClient; connection: DesignMyNightConnection }> {
  const { db, now, ...clientOptions } = deps ?? {};
  const connection = await loadDesignMyNightConnection(tenantId, { db, now });
  if (!connection) {
    throw new DesignMyNightError('config', 'DesignMyNight is not connected for this tenant');
  }
  if (!connection.enabled) {
    throw new DesignMyNightError('config', 'DesignMyNight is disabled for this tenant');
  }
  return {
    client: createDesignMyNightClientFromConnection(connection, clientOptions),
    connection,
  };
}
