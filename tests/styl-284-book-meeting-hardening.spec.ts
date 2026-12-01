import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { bookMeeting } from '../src/app/api/chat/stream/calendar';
import {
  appointmentWithinSalonOpeningHours,
  normaliseOpeningHours,
} from '../src/lib/opening-hours';
import { utcToLocalParts } from '../src/lib/calendar/availability';
import { nextUkWeekdayDate, ukSlotUtcIso } from './helpers/uk-future-weekday';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321';
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const seedTenantId = '10000000-0000-0000-0000-000000000001';
const seedStaffId = '30000000-0000-0000-0000-000000000003';
const seedServiceId = '40000000-0000-0000-0000-000000000001';
const foreignServiceId = 'f0000000-0000-0000-0000-000000000099';

test.describe('STYL-284 bookMeeting hardening', () => {
  test.beforeEach(async () => {
    await admin.from('appointments').delete().eq('tenant_id', seedTenantId);
    await admin
      .from('tenants')
      .update({
        general_operating_hours: {
          monday: { closed: false, open: '09:00', close: '17:00' },
          tuesday: { closed: false, open: '09:00', close: '17:00' },
          wednesday: { closed: false, open: '09:00', close: '17:00' },
          thursday: { closed: false, open: '09:00', close: '17:00' },
          friday: { closed: false, open: '09:00', close: '17:00' },
          saturday: { closed: true, open: '09:00', close: '17:00' },
          sunday: { closed: true, open: '09:00', close: '17:00' },
        },
        is_24_7: false,
      })
      .eq('id', seedTenantId);
  });

  test('appointmentWithinSalonOpeningHours rejects slots outside saved hours', () => {
    const view = normaliseOpeningHours({
      monday: { closed: false, open: '09:00', close: '17:00' },
      tuesday: { closed: false, open: '09:00', close: '17:00' },
      wednesday: { closed: false, open: '09:00', close: '17:00' },
      thursday: { closed: false, open: '09:00', close: '17:00' },
      friday: { closed: false, open: '09:00', close: '17:00' },
      saturday: { closed: true, open: '09:00', close: '17:00' },
      sunday: { closed: true, open: '09:00', close: '17:00' },
    });
    const day = nextUkWeekdayDate();
    const start = new Date(ukSlotUtcIso(day, '08:00'));
    const end = new Date(ukSlotUtcIso(day, '08:30'));
    const startParts = utcToLocalParts(start, 'Europe/London');
    const endParts = utcToLocalParts(end, 'Europe/London');
    expect(appointmentWithinSalonOpeningHours(startParts, endParts, view)).toBe(false);
  });

  test('bookMeeting rejects a service id from another tenant', async () => {
    const day = nextUkWeekdayDate();
    const result = await bookMeeting(
      seedTenantId,
      seedStaffId,
      foreignServiceId,
      'Cross Tenant',
      `styl284_cross_${Date.now()}@example.com`,
      '07700900100',
      ukSlotUtcIso(day, '10:00'),
      ukSlotUtcIso(day, '10:30'),
      'Europe/London',
    );
    expect(result).toContain('Service not found');
  });

  test('bookMeeting rejects slots outside opening hours at insert time', async () => {
    let day = nextUkWeekdayDate();
    const start = ukSlotUtcIso(day, '07:30');
    const end = ukSlotUtcIso(day, '08:00');
    const result = await bookMeeting(
      seedTenantId,
      seedStaffId,
      seedServiceId,
      'Early Bird',
      `styl284_early_${Date.now()}@example.com`,
      '07700900101',
      start,
      end,
      'Europe/London',
    );
    expect(result).toMatch(/outside our opening hours/i);
  });

  test('concurrent bookings for the same slot leave exactly one appointment', async () => {
    const day = nextUkWeekdayDate();
    const start = ukSlotUtcIso(day, '11:00');
    const end = ukSlotUtcIso(day, '11:30');
    const [first, second] = await Promise.all([
      bookMeeting(
        seedTenantId,
        seedStaffId,
        seedServiceId,
        'Concurrent A',
        `styl284_a_${Date.now()}@example.com`,
        '07700900102',
        start,
        end,
        'Europe/London',
      ),
      bookMeeting(
        seedTenantId,
        seedStaffId,
        seedServiceId,
        'Concurrent B',
        `styl284_b_${Date.now()}@example.com`,
        '07700900103',
        start,
        end,
        'Europe/London',
      ),
    ]);
    const successes = [first, second].filter((msg) => msg.includes('Successfully booked'));
    const failures = [first, second].filter((msg) => msg.match(/no longer available|could not be saved/i));
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const { data: rows } = await admin
      .from('appointments')
      .select('id')
      .eq('tenant_id', seedTenantId)
      .eq('staff_id', seedStaffId)
      .eq('start_time', start);
    expect(rows?.length).toBe(1);
  });
});