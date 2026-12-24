import { test, expect } from '@playwright/test';
import { decryptToken } from '../../src/lib/crypto';
import {
  DESIGNMYNIGHT_CONNECTIONS_TABLE,
  createDesignMyNightClientForTenant,
  disconnectDesignMyNight,
  loadDesignMyNightConnection,
  loadDesignMyNightPublicStatus,
  saveDesignMyNightConnection,
  type DesignMyNightConnectionRow,
  type DesignMyNightStore,
} from '../../src/lib/designmynight';

const TENANT = '11111111-1111-4111-8111-111111111111';
const VENUE = '552435790df6902b7256f237';
const APP_ID = 'dmn-app-id-wave1';
const API_KEY = 'dmn-api-key-plaintext-never-store';

type FilterEq = { tenant_id?: string };

function memoryStore(initial: DesignMyNightConnectionRow[] = []) {
  const rows = [...initial];
  const store: DesignMyNightStore = {
    from(table: string) {
      if (table !== DESIGNMYNIGHT_CONNECTIONS_TABLE) {
        throw new Error(`unexpected table ${table}`);
      }
      return {
        select() {
          return {
            eq(column: string, value: string) {
              const filters: FilterEq = { [column]: value };
              return {
                async maybeSingle() {
                  const row = rows.find((candidate) =>
                    Object.entries(filters).every(
                      ([key, expected]) =>
                        String((candidate as Record<string, unknown>)[key]) === expected,
                    ),
                  );
                  return { data: row ?? null, error: null };
                },
              };
            },
          };
        },
        upsert(payload: DesignMyNightConnectionRow) {
          const index = rows.findIndex((row) => row.tenant_id === payload.tenant_id);
          if (index >= 0) rows[index] = { ...rows[index], ...payload };
          else rows.push(payload);
          return Promise.resolve({ data: payload, error: null });
        },
        delete() {
          return {
            eq(column: string, value: string) {
              const next = rows.filter(
                (row) => String((row as Record<string, unknown>)[column]) !== value,
              );
              rows.splice(0, rows.length, ...next);
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  } as DesignMyNightStore;
  return { store, rows };
}

test.describe('DesignMyNight connection helpers', () => {
  test.beforeAll(() => {
    if (!process.env.TOKEN_ENC_KEY) {
      process.env.TOKEN_ENC_KEY = 'designmynight_wave1_token_enc_key_32';
    }
  });

  test('encrypts credentials on save and decrypts only on server load', async () => {
    const { store, rows } = memoryStore();
    const now = () => new Date('2026-12-24T12:00:00.000Z');

    const saved = await saveDesignMyNightConnection(
      TENANT,
      {
        venueId: VENUE,
        appId: APP_ID,
        apiKey: API_KEY,
        defaultBookingType: 'lunch-type-id',
      },
      { db: store, now },
    );

    expect(saved.hasCredentials).toBe(true);
    expect(saved.venueId).toBe(VENUE);
    expect(saved.defaultBookingType).toBe('lunch-type-id');
    expect(saved.enabled).toBe(true);
    expect(saved.connectedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(JSON.stringify(saved)).not.toContain(API_KEY);
    expect(JSON.stringify(saved)).not.toContain(APP_ID);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.app_id_enc).not.toBe(APP_ID);
    expect(rows[0]?.api_key_enc).not.toBe(API_KEY);
    expect(rows[0]?.app_id_enc.startsWith('v1:')).toBe(true);
    expect(decryptToken(rows[0]!.app_id_enc)).toBe(APP_ID);
    expect(decryptToken(rows[0]!.api_key_enc)).toBe(API_KEY);

    const publicStatus = await loadDesignMyNightPublicStatus(TENANT, { db: store });
    expect(publicStatus?.hasCredentials).toBe(true);
    expect(JSON.stringify(publicStatus)).not.toContain(API_KEY);
    expect(JSON.stringify(publicStatus)).not.toContain(rows[0]!.api_key_enc);

    const loaded = await loadDesignMyNightConnection(TENANT, { db: store });
    expect(loaded?.appId).toBe(APP_ID);
    expect(loaded?.apiKey).toBe(API_KEY);
  });

  test('disconnect removes the row', async () => {
    const { store, rows } = memoryStore();
    await saveDesignMyNightConnection(
      TENANT,
      { venueId: VENUE, appId: APP_ID, apiKey: API_KEY },
      { db: store },
    );
    expect(rows).toHaveLength(1);
    await disconnectDesignMyNight(TENANT, { db: store });
    expect(rows).toHaveLength(0);
    expect(await loadDesignMyNightConnection(TENANT, { db: store })).toBeNull();
  });

  test('createDesignMyNightClientForTenant uses decrypted credentials and skips disabled connections', async () => {
    const { store } = memoryStore();
    await saveDesignMyNightConnection(
      TENANT,
      { venueId: VENUE, appId: APP_ID, apiKey: API_KEY, enabled: true },
      { db: store },
    );

    const { fetchImpl, calls } = (() => {
      const calls: string[] = [];
      const fetchImpl: typeof fetch = async (input) => {
        calls.push(String(input));
        return new Response(
          JSON.stringify({
            payload: { valid: false, action: 'reject', depositRequired: false },
            status: 200,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      };
      return { fetchImpl, calls };
    })();

    const ready = await createDesignMyNightClientForTenant(TENANT, { db: store, fetch: fetchImpl });
    await ready.client.testConnection(VENUE);
    expect(calls[0]).toContain(`/venues/${VENUE}/booking-availability`);

    await saveDesignMyNightConnection(
      TENANT,
      { venueId: VENUE, appId: APP_ID, apiKey: API_KEY, enabled: false },
      { db: store },
    );
    await expect(createDesignMyNightClientForTenant(TENANT, { db: store })).rejects.toThrow(
      /disabled/i,
    );
  });
});
