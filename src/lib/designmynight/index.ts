/**
 * DesignMyNight (Access Collins) v4 booking integration — Wave 1 contract.
 *
 * Server-only. Wave 2 booking tools and the dashboard UI should import from
 * this barrel and must not read `app_id_enc` / `api_key_enc` from the client.
 */

export {
  DESIGNMYNIGHT_AVAILABILITY_OUTCOMES,
  DESIGNMYNIGHT_BOOKING_MODE,
  DESIGNMYNIGHT_CONNECTIONS_TABLE,
  DESIGNMYNIGHT_DEFAULT_BASE_URL,
  DESIGNMYNIGHT_DEFAULT_TIMEOUT_MS,
  DESIGNMYNIGHT_REFERENCE_COLUMN,
  type DesignMyNightAvailabilityOutcome,
} from './constants';

export {
  DesignMyNightError,
  isDesignMyNightError,
  type DesignMyNightErrorCode,
  type DesignMyNightRateLimitInfo,
} from './errors';

export type {
  DesignMyNightAvailabilityParams,
  DesignMyNightAvailabilityResult,
  DesignMyNightBookingRules,
  DesignMyNightBookingRulesParams,
  DesignMyNightClientOptions,
  DesignMyNightConnection,
  DesignMyNightConnectionRow,
  DesignMyNightConnectionTestResult,
  DesignMyNightCreateBookingParams,
  DesignMyNightCreateBookingResult,
  DesignMyNightCreatedBooking,
  DesignMyNightCredentials,
  DesignMyNightFieldSuggestedValue,
  DesignMyNightFieldValidation,
  DesignMyNightPublicStatus,
  DesignMyNightSaveConnectionInput,
} from './types';

export {
  DesignMyNightClient,
  buildDesignMyNightAuthorizationHeader,
  createDesignMyNightClient,
} from './client';

export {
  createDesignMyNightClientForTenant,
  createDesignMyNightClientFromConnection,
  disconnectDesignMyNight,
  loadDesignMyNightConnection,
  loadDesignMyNightPublicStatus,
  saveDesignMyNightConnection,
  type DesignMyNightConfigDeps,
  type DesignMyNightStore,
} from './config';
