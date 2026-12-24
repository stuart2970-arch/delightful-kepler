import type { DesignMyNightAvailabilityOutcome } from './constants';

export type DesignMyNightCredentials = {
  appId: string;
  apiKey: string;
};

export type DesignMyNightClientOptions = {
  appId: string;
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export type DesignMyNightFieldSuggestedValue = {
  value: unknown;
  valid: boolean;
  message: string | null;
  action: DesignMyNightAvailabilityOutcome | null;
  offers: unknown[] | null;
};

export type DesignMyNightFieldValidation = {
  valid: boolean;
  errors: unknown[];
  suggestedValues: DesignMyNightFieldSuggestedValue[];
  rules: Record<string, unknown> | null;
};

export type DesignMyNightBookingRulesParams = {
  type?: string;
  date?: string;
};

export type DesignMyNightBookingRules = {
  bookingsFrom: string | null;
  bookingsTo: string | null;
  bookingAvailable: boolean;
  maxDurationMinutes: number | null;
  bookingNotes: string | null;
  minPeople: number | null;
  maxPeople: number | null;
  bookingsShut: string | null;
  raw: Record<string, unknown>;
};

export type DesignMyNightAvailabilityParams = {
  type?: string;
  numPeople?: number;
  date?: string;
  time?: string;
  /** Duration in hours as a decimal, matching POST /v4/venues/{id}/booking-availability. */
  duration?: number;
};

export type DesignMyNightAvailabilityResult = {
  valid: boolean;
  outcome: DesignMyNightAvailabilityOutcome;
  depositRequired: boolean;
  preordersAvailable: boolean;
  /**
   * True when DesignMyNight requires a web handoff (deposit, pre-order, or no API submit URL).
   * Those steps cannot be completed through POST /v4/bookings.
   */
  handoffRequired: boolean;
  handoffUrl: string | null;
  apiSubmitUrl: string | null;
  returnUrlSupported: boolean;
  validation: {
    type: DesignMyNightFieldValidation | null;
    numPeople: DesignMyNightFieldValidation | null;
    date: DesignMyNightFieldValidation | null;
    time: DesignMyNightFieldValidation | null;
    duration: DesignMyNightFieldValidation | null;
  };
  bookingDetails: Record<string, unknown>;
  raw: Record<string, unknown>;
};

export type DesignMyNightCreateBookingParams = {
  venueId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  numPeople: number;
  type: string;
  date: string;
  time: string;
  /** Duration in minutes, matching POST /v4/bookings. */
  duration?: number;
  notes?: string;
  dietaryNotes?: string;
  source?: string;
};

export type DesignMyNightCreatedBooking = {
  id: string | null;
  reference: string | null;
  status: string | null;
  venueId: string | null;
  date: string | null;
  time: string | null;
  numPeople: number | null;
  deposits: unknown[];
  preorders: unknown[];
  raw: Record<string, unknown>;
};

export type DesignMyNightCreateBookingResult = {
  booking: DesignMyNightCreatedBooking;
  bookingStatus: string | null;
  /**
   * True when the created booking still needs DesignMyNight-hosted payment or pre-order.
   * Wave 2 must send the customer to `handoffUrl` instead of treating the API create as complete.
   */
  handoffRequired: boolean;
  handoffUrl: string | null;
  raw: Record<string, unknown>;
};

export type DesignMyNightConnectionTestResult = {
  ok: true;
  venueId: string;
  httpStatus: number;
};

export type DesignMyNightPublicStatus = {
  tenantId: string;
  venueId: string;
  defaultBookingType: string | null;
  enabled: boolean;
  connectedAt: string | null;
  createdAt: string;
  updatedAt: string;
  hasCredentials: boolean;
};

export type DesignMyNightConnection = DesignMyNightPublicStatus & {
  appId: string;
  apiKey: string;
};

export type DesignMyNightSaveConnectionInput = {
  venueId: string;
  appId: string;
  apiKey: string;
  defaultBookingType?: string | null;
  enabled?: boolean;
};

export type DesignMyNightConnectionRow = {
  tenant_id: string;
  venue_id: string;
  app_id_enc: string;
  api_key_enc: string;
  default_booking_type: string | null;
  enabled: boolean;
  connected_at: string | null;
  created_at: string;
  updated_at: string;
};
