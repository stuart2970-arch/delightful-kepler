import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import path from 'path';
import dotenv from 'dotenv';
import { isRwgUiEnabled } from '../src/lib/rwg-ui';
import { DESIGNMYNIGHT_BOOKING_MODE } from '../src/lib/designmynight';

dotenv.config({ path: path.resolve(__dirname, '../.env.test'), override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

function adminClient() {
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe('DesignMyNight tenants are excluded from Reserve with Google feeds', () => {
  let includedId = '';
  let excludedId = '';
  let includedServiceId = '';
  let excludedServiceId = '';
  let includedName = '';
  let excludedName = '';

  test.beforeAll(async () => {
    expect(serviceRoleKey, 'local service role key').not.toEqual('');
    expect(supabaseUrl).not.toContain('tkoasyjvrgaglofpzduq');
    const suffix = `${Date.now()}`;
    includedName = `Harbour Calendar ${suffix}`;
    excludedName = `Harbour DMN ${suffix}`;
    const admin = adminClient();

    const { data: included, error: includedErr } = await admin
      .from('tenants')
      .insert({
        company_name: includedName,
        slug: `harbour-cal-${suffix}`,
        is_rwg_enabled: true,
        rwg_business_name: includedName,
        rwg_street_address: '1 Calendar Lane',
        rwg_city: 'London',
        rwg_postcode: 'SW1A 1AA',
        rwg_phone: '+447700900001',
        booking_mode: 'single_calendar',
      })
      .select('id')
      .single();
    expect(includedErr).toBeNull();
    includedId = included!.id;

    const { data: excluded, error: excludedErr } = await admin
      .from('tenants')
      .insert({
        company_name: excludedName,
        slug: `harbour-dmn-${suffix}`,
        is_rwg_enabled: true,
        rwg_business_name: excludedName,
        rwg_street_address: '2 Collins Lane',
        rwg_city: 'London',
        rwg_postcode: 'SW1A 1AA',
        rwg_phone: '+447700900002',
        booking_mode: DESIGNMYNIGHT_BOOKING_MODE,
      })
      .select('id')
      .single();
    expect(excludedErr).toBeNull();
    excludedId = excluded!.id;

    const { data: includedService, error: includedServiceErr } = await admin
      .from('services')
      .insert({
        tenant_id: includedId,
        name: `Calendar Cut ${suffix}`,
        duration_minutes: 30,
        buffer_minutes: 0,
        price: 25,
      })
      .select('id')
      .single();
    expect(includedServiceErr).toBeNull();
    includedServiceId = includedService!.id;

    const { data: excludedService, error: excludedServiceErr } = await admin
      .from('services')
      .insert({
        tenant_id: excludedId,
        name: `DMN Cut ${suffix}`,
        duration_minutes: 30,
        buffer_minutes: 0,
        price: 40,
      })
      .select('id')
      .single();
    expect(excludedServiceErr).toBeNull();
    excludedServiceId = excludedService!.id;
  });

  test.afterAll(async () => {
    const admin = adminClient();
    if (includedId) await admin.from('tenants').delete().eq('id', includedId);
    if (excludedId) await admin.from('tenants').delete().eq('id', excludedId);
  });

  test('designmynight tenants stay out of merchants, services, and availability feeds', async () => {
    process.env.RWG_UI_ENABLED = 'true';
    expect(isRwgUiEnabled()).toBe(true);
    try {
      const { GET: merchantsGet } = await import('../src/app/api/rwg/feeds/merchants/route');
      const { GET: servicesGet } = await import('../src/app/api/rwg/feeds/services/route');
      const { GET: availabilityGet } = await import('../src/app/api/rwg/feeds/availability/route');

      const merchantsResponse = await merchantsGet();
      expect(merchantsResponse.status).toBe(200);
      const merchants = await merchantsResponse.json();
      const merchantIds = merchants.map((row: { merchant?: { id?: string } }) => row.merchant?.id);
      expect(merchantIds).toContain(includedId);
      expect(merchantIds).not.toContain(excludedId);
      expect(JSON.stringify(merchants)).not.toContain(excludedName);

      const servicesResponse = await servicesGet();
      expect(servicesResponse.status).toBe(200);
      const services = await servicesResponse.json();
      const serviceMerchantIds = services.map(
        (row: { service?: { merchant_id?: string; id?: string } }) => row.service?.merchant_id,
      );
      expect(serviceMerchantIds).toContain(includedId);
      expect(serviceMerchantIds).not.toContain(excludedId);
      expect(services.some((row: { service?: { id?: string } }) => row.service?.id === includedServiceId)).toBe(true);
      expect(services.some((row: { service?: { id?: string } }) => row.service?.id === excludedServiceId)).toBe(false);

      const availabilityResponse = await availabilityGet();
      expect(availabilityResponse.status).toBe(200);
      const availability = await availabilityResponse.json();
      expect(
        availability.some(
          (row: { availability?: { merchant_id?: string } }) => row.availability?.merchant_id === excludedId,
        ),
      ).toBe(false);
    } finally {
      delete process.env.RWG_UI_ENABLED;
    }
  });
});
