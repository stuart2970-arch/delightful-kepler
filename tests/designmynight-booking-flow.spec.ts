import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import path from 'path';
import dotenv from 'dotenv';
import {
  DESIGNMYNIGHT_CONNECTIONS_TABLE,
  DESIGNMYNIGHT_REFERENCE_COLUMN,
  saveDesignMyNightConnection,
  disconnectDesignMyNight,
} from '../src/lib/designmynight';
import { bookDesignMyNightTable } from '../src/lib/booking/designmynight-flow';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const seedTenantId = '10000000-0000-0000-0000-000000000001';
const REFERENCE = 'DMN-WAVE2-PERSIST';

function envelope(payload: unknown, status = 200) {
  return { payload, status, statusText: status === 200 ? 'OK' : 'Error' };
}

test.describe('DesignMyNight Wave 2 appointment persistence', () => {
  test.beforeAll(() => {
    if (!process.env.TOKEN_ENC_KEY) {
      process.env.TOKEN_ENC_KEY = 'designmynight_wave2_token_enc_key_32';
    }
  });

  test.afterEach(async () => {
    await supabaseAdmin
      .from('appointments')
      .delete()
      .eq('tenant_id', seedTenantId)
      .eq(DESIGNMYNIGHT_REFERENCE_COLUMN, REFERENCE);
    await disconnectDesignMyNight(seedTenantId).catch(() => undefined);
  });

  test('accept booking writes DMN- reference onto appointments', async () => {
    await saveDesignMyNightConnection(seedTenantId, {
      venueId: 'venue-persist-test',
      appId: 'wave2-app',
      apiKey: 'wave2-key',
      defaultBookingType: 'lunch',
    });

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/booking-availability')) {
        return new Response(
          JSON.stringify(
            envelope({
              valid: true,
              action: 'accept',
              depositRequired: false,
              validation: {},
            }),
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify(
          envelope({
            booking: { reference: REFERENCE, status: 'confirmed' },
            bookingStatus: 'confirmed',
          }),
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const result = await bookDesignMyNightTable(
      seedTenantId,
      {
        firstName: 'Wave',
        lastName: 'Two',
        email: 'wave2-persist@example.com',
        phone: '+447700900222',
        numPeople: 4,
        date: '2026-12-31',
        time: '19:00',
        durationMinutes: 90,
      },
      { deps: { fetch: fetchImpl }, timezone: 'Europe/London' },
    );

    expect(result.booked).toBe(true);
    expect(result.reference).toBe(REFERENCE);

    const { data, error } = await supabaseAdmin
      .from('appointments')
      .select(`id, customer_email, staff_id, service_id, ${DESIGNMYNIGHT_REFERENCE_COLUMN}`)
      .eq('tenant_id', seedTenantId)
      .eq(DESIGNMYNIGHT_REFERENCE_COLUMN, REFERENCE)
      .maybeSingle();

    expect(error).toBeNull();
    expect(data?.[DESIGNMYNIGHT_REFERENCE_COLUMN]).toBe(REFERENCE);
    expect(data?.customer_email).toBe('wave2-persist@example.com');
    expect(data?.staff_id).toBeNull();
    expect(data?.service_id).toBeNull();

    const { data: creds } = await supabaseAdmin
      .from(DESIGNMYNIGHT_CONNECTIONS_TABLE)
      .select('app_id_enc, api_key_enc')
      .eq('tenant_id', seedTenantId)
      .maybeSingle();
    expect(JSON.stringify(creds)).not.toContain('wave2-key');
    expect(JSON.stringify(creds)).not.toContain('wave2-app');
  });
});
