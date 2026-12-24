import {
  DESIGNMYNIGHT_AVAILABILITY_OUTCOMES,
  DESIGNMYNIGHT_DEFAULT_BASE_URL,
  DESIGNMYNIGHT_DEFAULT_TIMEOUT_MS,
  type DesignMyNightAvailabilityOutcome,
} from './constants';
import { DesignMyNightError, type DesignMyNightRateLimitInfo } from './errors';
import type {
  DesignMyNightAvailabilityParams,
  DesignMyNightAvailabilityResult,
  DesignMyNightBookingRules,
  DesignMyNightBookingRulesParams,
  DesignMyNightClientOptions,
  DesignMyNightConnectionTestResult,
  DesignMyNightCreateBookingParams,
  DesignMyNightCreateBookingResult,
  DesignMyNightCreatedBooking,
  DesignMyNightFieldSuggestedValue,
  DesignMyNightFieldValidation,
} from './types';

type JsonObject = Record<string, unknown>;

type Envelope = {
  payload?: unknown;
  status?: unknown;
  statusText?: unknown;
};

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

function asObject(value: unknown): JsonObject {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as JsonObject;
  }
  return {};
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  return fallback;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Builds `Authorization: <AppID>:<key>` as required by DesignMyNight API Basics.
 * Callers must never log the returned value.
 */
export function buildDesignMyNightAuthorizationHeader(appId: string, apiKey: string): string {
  return `${appId}:${apiKey}`;
}

function parseRateLimit(headers: Headers): DesignMyNightRateLimitInfo {
  const limitRaw = headers.get('x-ratelimit-limit');
  const remainingRaw = headers.get('x-ratelimit-remaining');
  const limit = limitRaw != null && limitRaw !== '' ? Number.parseInt(limitRaw, 10) : NaN;
  const remaining =
    remainingRaw != null && remainingRaw !== '' ? Number.parseInt(remainingRaw, 10) : NaN;
  return {
    limit: Number.isFinite(limit) ? limit : null,
    remaining: Number.isFinite(remaining) ? remaining : null,
    reset: headers.get('x-ratelimit-reset'),
    retryAfter: headers.get('retry-after'),
  };
}

function mapHttpError(
  status: number,
  statusText: string,
  rateLimit: DesignMyNightRateLimitInfo,
): DesignMyNightError {
  if (status === 401 || status === 403) {
    return new DesignMyNightError('auth', `DesignMyNight authentication failed (${status})`, {
      status,
    });
  }
  if (status === 429) {
    const resetHint = rateLimit.reset ? ` Reset at ${rateLimit.reset}.` : '';
    return new DesignMyNightError(
      'rate_limit',
      `DesignMyNight hourly rate limit exceeded (429).${resetHint}`,
      { status, rateLimit },
    );
  }
  if (status === 404) {
    return new DesignMyNightError('not_found', 'DesignMyNight resource was not found (404)', {
      status,
    });
  }
  if (status >= 400 && status < 500) {
    const detail = statusText ? `: ${statusText}` : '';
    return new DesignMyNightError(
      'validation',
      `DesignMyNight rejected the request (${status})${detail}`,
      { status },
    );
  }
  return new DesignMyNightError('server', `DesignMyNight server error (${status})`, { status });
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: string }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function parseOutcome(value: unknown): DesignMyNightAvailabilityOutcome {
  if (
    typeof value === 'string' &&
    (DESIGNMYNIGHT_AVAILABILITY_OUTCOMES as readonly string[]).includes(value)
  ) {
    return value as DesignMyNightAvailabilityOutcome;
  }
  return 'reject';
}

function parseSuggestedValue(raw: unknown): DesignMyNightFieldSuggestedValue {
  const obj = asObject(raw);
  const action = obj.action;
  return {
    value: obj.value ?? null,
    valid: asBoolean(obj.valid),
    message: asString(obj.message),
    action:
      typeof action === 'string' &&
      (DESIGNMYNIGHT_AVAILABILITY_OUTCOMES as readonly string[]).includes(action)
        ? (action as DesignMyNightAvailabilityOutcome)
        : null,
    offers: Array.isArray(obj.offers) ? obj.offers : null,
  };
}

function parseFieldValidation(raw: unknown): DesignMyNightFieldValidation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = asObject(raw);
  return {
    valid: asBoolean(obj.valid),
    errors: asArray(obj.errors),
    suggestedValues: asArray(obj.suggestedValues).map(parseSuggestedValue),
    rules: obj.rules && typeof obj.rules === 'object' ? asObject(obj.rules) : null,
  };
}

function parseNextUrls(payload: JsonObject): { web: string | null; api: string | null } {
  const next = asObject(payload.next);
  return {
    web: asString(next.web) || asString(next.url) || asString(payload.redirectUrl),
    api: asString(next.api) || asString(next.apiUrl),
  };
}

function combineNotes(notes?: string, dietaryNotes?: string): string | undefined {
  const parts = [notes?.trim(), dietaryNotes?.trim() ? `Dietary: ${dietaryNotes.trim()}` : '']
    .filter(Boolean);
  return parts.length ? parts.join('\n') : undefined;
}

function parseCreatedBooking(payload: JsonObject): DesignMyNightCreatedBooking {
  const booking = asObject(payload.booking);
  const source = Object.keys(booking).length ? booking : payload;
  return {
    id: asString(source._id) || asString(source.id),
    reference: asString(source.reference),
    status: asString(source.status) || asString(payload.bookingStatus),
    venueId: asString(source.venue_id),
    date: asString(source.date),
    time: asString(source.time),
    numPeople: asNumber(source.num_people),
    deposits: asArray(source.deposits),
    preorders: asArray(source.preorders),
    raw: source,
  };
}

function bookingNeedsHandoff(booking: DesignMyNightCreatedBooking, payload: JsonObject): boolean {
  if (booking.deposits.length > 0) return true;
  if (booking.preorders.length > 0) return true;
  const next = parseNextUrls(payload);
  return Boolean(next.web && !next.api);
}

function bookingHandoffUrl(payload: JsonObject): string | null {
  return parseNextUrls(payload).web;
}

export class DesignMyNightClient {
  private readonly appId: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: DesignMyNightClientOptions) {
    const appId = options.appId?.trim() ?? '';
    const apiKey = options.apiKey?.trim() ?? '';
    if (!appId || !apiKey) {
      throw new DesignMyNightError('config', 'DesignMyNight App ID and API key are required');
    }
    this.appId = appId;
    this.apiKey = apiKey;
    this.baseUrl = trimBaseUrl(options.baseUrl?.trim() || DESIGNMYNIGHT_DEFAULT_BASE_URL);
    this.timeoutMs = options.timeoutMs ?? DESIGNMYNIGHT_DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  /**
   * Official DesignMyNight docs use POST /v4/venues/{id}/booking-rules with
   * `type` and `date` query params. Wave 2 should pass those when known.
   */
  async getBookingRules(
    venueId: string,
    params: DesignMyNightBookingRulesParams = {},
  ): Promise<DesignMyNightBookingRules> {
    const query = new URLSearchParams();
    if (params.type) query.set('type', params.type);
    if (params.date) query.set('date', params.date);
    const queryString = query.toString();
    const suffix = queryString ? `?${queryString}` : '';
    const payload = await this.requestJson(
      'POST',
      `/venues/${encodeURIComponent(venueId)}/booking-rules${suffix}`,
    );
    return {
      bookingsFrom: asString(payload.bookings_from),
      bookingsTo: asString(payload.bookings_to),
      bookingAvailable: asBoolean(payload.booking_available, true),
      maxDurationMinutes: asNumber(payload.max_duration),
      bookingNotes: asString(payload.booking_notes),
      minPeople: asNumber(payload.min_people),
      maxPeople: asNumber(payload.max_people),
      bookingsShut: asString(payload.bookings_shut),
      raw: payload,
    };
  }

  async checkAvailability(
    venueId: string,
    params: DesignMyNightAvailabilityParams = {},
  ): Promise<DesignMyNightAvailabilityResult> {
    const body: JsonObject = {};
    if (params.type) body.type = params.type;
    if (params.numPeople != null) body.num_people = params.numPeople;
    if (params.date) body.date = params.date;
    if (params.time) body.time = params.time;
    if (params.duration != null) body.duration = params.duration;

    const payload = await this.requestJson(
      'POST',
      `/venues/${encodeURIComponent(venueId)}/booking-availability`,
      body,
    );
    const validationRaw = asObject(payload.validation);
    const next = parseNextUrls(payload);
    const depositRequired = asBoolean(payload.depositRequired);
    const preordersAvailable = asBoolean(payload.preordersAvailable);
    const outcome = parseOutcome(payload.action);
    const handoffRequired = Boolean(
      depositRequired || preordersAvailable || (next.web && !next.api),
    );

    return {
      valid: asBoolean(payload.valid),
      outcome,
      depositRequired,
      preordersAvailable,
      handoffRequired,
      handoffUrl: next.web,
      apiSubmitUrl: next.api,
      returnUrlSupported: Boolean(next.web),
      validation: {
        type: parseFieldValidation(validationRaw.type),
        numPeople: parseFieldValidation(validationRaw.num_people),
        date: parseFieldValidation(validationRaw.date),
        time: parseFieldValidation(validationRaw.time),
        duration: parseFieldValidation(validationRaw.duration),
      },
      bookingDetails: asObject(payload.bookingDetails),
      raw: payload,
    };
  }

  async createBooking(params: DesignMyNightCreateBookingParams): Promise<DesignMyNightCreateBookingResult> {
    const notes = combineNotes(params.notes, params.dietaryNotes);
    const body: JsonObject = {
      source: params.source?.trim() || 'partner',
      first_name: params.firstName,
      last_name: params.lastName,
      email: params.email,
      phone: params.phone,
      num_people: params.numPeople,
      type: params.type,
      venue_id: params.venueId,
      date: params.date,
      time: params.time,
    };
    if (params.duration != null) body.duration = params.duration;
    if (notes) body.notes = notes;

    const payload = await this.requestJson('POST', '/bookings', body);
    const booking = parseCreatedBooking(payload);
    return {
      booking,
      bookingStatus: asString(payload.bookingStatus) || booking.status,
      handoffRequired: bookingNeedsHandoff(booking, payload),
      handoffUrl: bookingHandoffUrl(payload),
      raw: payload,
    };
  }

  /**
   * Read-only connection check for the Wave 2 dashboard "Test connection" button.
   * Posts an empty availability probe so no booking is created.
   */
  async testConnection(venueId: string): Promise<DesignMyNightConnectionTestResult> {
    await this.checkAvailability(venueId, {});
    return { ok: true, venueId, httpStatus: 200 };
  }

  private async requestJson(
    method: 'GET' | 'POST',
    path: string,
    body?: JsonObject,
  ): Promise<JsonObject> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers: Record<string, string> = {
      Authorization: buildDesignMyNightAuthorizationHeader(this.appId, this.apiKey),
      Accept: 'application/json',
    };
    if (body) headers['Content-Type'] = 'application/json';

    try {
      const response = await this.fetchImpl(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const rateLimit = parseRateLimit(response.headers);
      const envelope = await this.readEnvelope(response);
      if (!response.ok) {
        const statusText =
          asString(envelope.statusText) || response.statusText || asString(envelope.payload) || '';
        throw mapHttpError(response.status, statusText, rateLimit);
      }
      const payload = envelope.payload;
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return payload as JsonObject;
      }
      if (payload == null) return {};
      return { value: payload };
    } catch (error) {
      if (error instanceof DesignMyNightError) throw error;
      if (isAbortError(error)) {
        throw new DesignMyNightError(
          'timeout',
          `DesignMyNight request timed out after ${this.timeoutMs}ms`,
          { cause: error },
        );
      }
      throw new DesignMyNightError('network', 'DesignMyNight network request failed', {
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async readEnvelope(response: Response): Promise<Envelope> {
    const text = await response.text();
    if (!text) return {};
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Envelope;
      }
      return { payload: parsed };
    } catch {
      return { statusText: text.slice(0, 200) };
    }
  }
}

export function createDesignMyNightClient(options: DesignMyNightClientOptions): DesignMyNightClient {
  return new DesignMyNightClient(options);
}
