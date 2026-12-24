import { test, expect } from '@playwright/test';
import { DESIGNMYNIGHT_BOOKING_MODE } from '../../src/lib/designmynight';
import {
  dashboardStatusHasSecrets,
  toDashboardStatus,
} from '../../src/lib/integrations/designmynight-dashboard';
import {
  RWG_FEED_EXCLUDED_BOOKING_MODES,
  rwgExcludedBookingModesFilter,
} from '../../src/lib/rwg-feed-filters';

test.describe('DesignMyNight dashboard status mapping', () => {
  test('public status never includes credential keys', () => {
    const payload = toDashboardStatus(
      {
        tenantId: 't1',
        venueId: 'venue-1',
        defaultBookingType: 'table',
        enabled: true,
        connectedAt: '2026-12-24T12:00:00.000Z',
        createdAt: '2026-12-24T12:00:00.000Z',
        updatedAt: '2026-12-24T12:00:00.000Z',
        hasCredentials: true,
      },
      DESIGNMYNIGHT_BOOKING_MODE,
    );
    expect(payload.connected).toBe(true);
    expect(payload.venueId).toBe('venue-1');
    expect(payload.bookingMode).toBe(DESIGNMYNIGHT_BOOKING_MODE);
    expect(dashboardStatusHasSecrets(payload)).toBe(false);
    expect(payload).not.toHaveProperty('appId');
    expect(payload).not.toHaveProperty('apiKey');
    expect(payload).not.toHaveProperty('app_id_enc');
    expect(payload).not.toHaveProperty('api_key_enc');
  });

  test('disconnected tenants return an empty public status', () => {
    const payload = toDashboardStatus(null, 'single_calendar');
    expect(payload).toEqual({
      connected: false,
      venueId: null,
      defaultBookingType: null,
      enabled: false,
      connectedAt: null,
      hasCredentials: false,
      bookingMode: 'single_calendar',
    });
  });

  test('Reserve with Google excludes external_platform and designmynight', () => {
    expect(RWG_FEED_EXCLUDED_BOOKING_MODES).toContain('external_platform');
    expect(RWG_FEED_EXCLUDED_BOOKING_MODES).toContain(DESIGNMYNIGHT_BOOKING_MODE);
    expect(rwgExcludedBookingModesFilter()).toBe('(external_platform,designmynight)');
  });
});
