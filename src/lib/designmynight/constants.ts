/** Default DesignMyNight v4 API origin including the version prefix. */
export const DESIGNMYNIGHT_DEFAULT_BASE_URL = 'https://api.designmynight.com/v4';

/** Default HTTP timeout for DesignMyNight calls. */
export const DESIGNMYNIGHT_DEFAULT_TIMEOUT_MS = 10_000;

/** Booking mode stored on public.tenants.booking_mode. */
export const DESIGNMYNIGHT_BOOKING_MODE = 'designmynight';

/** Service-role table that holds encrypted App ID / API key and venue metadata. */
export const DESIGNMYNIGHT_CONNECTIONS_TABLE = 'tenant_designmynight_connections';

/** Nullable appointments column for DesignMyNight booking codes such as DMN-9980140810. */
export const DESIGNMYNIGHT_REFERENCE_COLUMN = 'designmynight_reference';

export const DESIGNMYNIGHT_AVAILABILITY_OUTCOMES = [
  'accept',
  'enquire',
  'may_enquire',
  'reject',
] as const;

export type DesignMyNightAvailabilityOutcome =
  (typeof DESIGNMYNIGHT_AVAILABILITY_OUTCOMES)[number];
