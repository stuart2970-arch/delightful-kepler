import { DESIGNMYNIGHT_BOOKING_MODE } from './designmynight/constants';

/**
 * Reserve with Google can only advertise StyleFlo-owned appointment inventory.
 * External booking links and DesignMyNight (Access Collins) tenants are excluded.
 */
export const RWG_FEED_EXCLUDED_BOOKING_MODES = [
  'external_platform',
  DESIGNMYNIGHT_BOOKING_MODE,
] as const;

export function rwgExcludedBookingModesFilter(): string {
  return `(${RWG_FEED_EXCLUDED_BOOKING_MODES.join(',')})`;
}

export function applyRwgFeedBookingModeFilter<
  Q extends { not: (column: string, operator: string, value: string) => Q },
>(query: Q): Q {
  return query.not('booking_mode', 'in', rwgExcludedBookingModesFilter());
}
