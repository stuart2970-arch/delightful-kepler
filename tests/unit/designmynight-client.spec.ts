import { test, expect } from '@playwright/test';
import {
  DESIGNMYNIGHT_DEFAULT_BASE_URL,
  DesignMyNightClient,
  DesignMyNightError,
  buildDesignMyNightAuthorizationHeader,
  createDesignMyNightClient,
  isDesignMyNightError,
} from '../../src/lib/designmynight';

const APP_ID = 'abc123';
const API_KEY = 'xyz789-super-secret';
const VENUE_ID = 'venue-test-1';
const BOOKING_TYPE_ID = 'type-brunch-1';
const BOOKING_ID = 'booking-test-1';

type CapturedRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
};

function envelope(payload: unknown, status = 200, extra?: Record<string, unknown>) {
  return {
    payload,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    ...extra,
  };
}

function jsonResponse(payload: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  const status = init?.status ?? 200;
  return new Response(JSON.stringify(envelope(payload, status)), {
    status,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

function mockFetch(handler: (req: CapturedRequest) => Response | Promise<Response>) {
  const calls: CapturedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    const raw = init?.headers;
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw instanceof Headers)) {
      for (const [key, value] of Object.entries(raw as Record<string, string>)) {
        headers[key] = value;
      }
    } else if (raw instanceof Headers) {
      raw.forEach((value, key) => {
        headers[key] = value;
      });
    }
    const captured: CapturedRequest = {
      url: String(input),
      method: init?.method || 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : init?.body ? String(init.body) : null,
    };
    calls.push(captured);
    return handler(captured);
  };
  return { fetchImpl, calls };
}

function clientWithFetch(fetchImpl: typeof fetch, timeoutMs = 5_000) {
  return createDesignMyNightClient({
    appId: APP_ID,
    apiKey: API_KEY,
    fetch: fetchImpl,
    timeoutMs,
  });
}

const field = (valid: boolean, extras: Record<string, unknown> = {}) => ({
  valid,
  errors: valid ? [] : [{ message: 'invalid' }],
  suggestedValues: [{ value: '19:00', valid: true, message: null }],
  rules: { min: 1, max: 12 },
  ...extras,
});

test.describe('DesignMyNight v4 client', () => {
  test('builds Authorization as AppID:key without a Bearer prefix', () => {
    expect(buildDesignMyNightAuthorizationHeader(APP_ID, API_KEY)).toBe(`${APP_ID}:${API_KEY}`);
    expect(buildDesignMyNightAuthorizationHeader(APP_ID, API_KEY)).not.toMatch(/^Bearer /);
  });

  test('sends Authorization header and never logs credentials', async () => {
    const logs: string[] = [];
    const warn = console.warn;
    const error = console.error;
    const log = console.log;
    console.warn = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };

    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({
        bookings_from: '08:00',
        bookings_to: '21:00',
        booking_available: true,
        max_duration: 90,
        booking_notes: 'Please read the terms',
        min_people: 2,
        max_people: 6,
        bookings_shut: '09:00',
      }),
    );

    try {
      const client = clientWithFetch(fetchImpl);
      const rules = await client.getBookingRules(VENUE_ID, {
        type: BOOKING_TYPE_ID,
        date: '2018-03-08',
      });
      expect(rules.bookingsFrom).toBe('08:00');
      expect(rules.bookingsTo).toBe('21:00');
      expect(rules.bookingAvailable).toBe(true);
      expect(rules.maxDurationMinutes).toBe(90);
      expect(rules.minPeople).toBe(2);
      expect(rules.maxPeople).toBe(6);
      expect(rules.bookingNotes).toContain('terms');
      expect(calls[0]?.headers.Authorization).toBe(`${APP_ID}:${API_KEY}`);
      expect(calls[0]?.method).toBe('POST');
      expect(calls[0]?.url).toBe(
        `${DESIGNMYNIGHT_DEFAULT_BASE_URL}/venues/${VENUE_ID}/booking-rules?type=${BOOKING_TYPE_ID}&date=2018-03-08`,
      );
      expect(logs.join('\n')).not.toContain(API_KEY);
      expect(logs.join('\n')).not.toContain(`${APP_ID}:${API_KEY}`);
    } finally {
      console.warn = warn;
      console.error = error;
      console.log = log;
    }
  });

  test('checkAvailability maps accept / enquire / may_enquire / reject and depositRequired', async () => {
    const cases: Array<{
      action: 'accept' | 'enquire' | 'may_enquire' | 'reject';
      depositRequired: boolean;
      preordersAvailable?: boolean;
      next?: Record<string, string>;
      handoffRequired: boolean;
    }> = [
      { action: 'accept', depositRequired: false, handoffRequired: false },
      {
        action: 'accept',
        depositRequired: true,
        next: { web: 'https://designmynight.com/pay/abc' },
        handoffRequired: true,
      },
      { action: 'enquire', depositRequired: false, handoffRequired: false },
      { action: 'may_enquire', depositRequired: false, handoffRequired: false },
      { action: 'reject', depositRequired: false, handoffRequired: false },
    ];

    for (const scenario of cases) {
      const { fetchImpl } = mockFetch(() =>
        jsonResponse({
          valid: scenario.action !== 'reject',
          action: scenario.action,
          depositRequired: scenario.depositRequired,
          preordersAvailable: scenario.preordersAvailable ?? false,
          next: scenario.next,
          validation: {
            type: field(true),
            num_people: field(true),
            date: field(true),
            time: field(true),
            duration: field(true),
          },
          bookingDetails: { venue_id: VENUE_ID },
        }),
      );
      const client = clientWithFetch(fetchImpl);
      const result = await client.checkAvailability(VENUE_ID, {
        type: 'lunch',
        numPeople: 4,
        date: '2026-03-16',
        time: '19:00',
        duration: 1.5,
      });
      expect(result.outcome, scenario.action).toBe(scenario.action);
      expect(result.depositRequired).toBe(scenario.depositRequired);
      expect(result.handoffRequired).toBe(scenario.handoffRequired);
      if (scenario.next?.web) {
        expect(result.handoffUrl).toBe(scenario.next.web);
      }
    }
  });

  test('checkAvailability posts booking fields and exposes field validity', async () => {
    const { fetchImpl, calls } = mockFetch((req) => {
      const body = JSON.parse(req.body || '{}') as Record<string, unknown>;
      expect(body.type).toBe('lunch');
      expect(body.num_people).toBe(4);
      expect(body.date).toBe('2026-03-16');
      expect(body.time).toBe('19:00');
      expect(body.duration).toBe(1.5);
      return jsonResponse({
        valid: false,
        action: 'reject',
        depositRequired: false,
        validation: {
          type: field(true),
          num_people: field(false),
          date: field(true),
          time: field(false),
          duration: field(true),
        },
      });
    });

    const result = await clientWithFetch(fetchImpl).checkAvailability(VENUE_ID, {
      type: 'lunch',
      numPeople: 4,
      date: '2026-03-16',
      time: '19:00',
      duration: 1.5,
    });
    expect(result.valid).toBe(false);
    expect(result.outcome).toBe('reject');
    expect(result.validation.numPeople?.valid).toBe(false);
    expect(result.validation.time?.valid).toBe(false);
    expect(calls[0]?.url).toContain(`/venues/${VENUE_ID}/booking-availability`);
  });

  test('createBooking returns a DMN- reference and surfaces deposit handoff', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({
        booking: {
          _id: BOOKING_ID,
          reference: 'DMN-9980140810',
          venue_id: VENUE_ID,
          date: '2018-04-19T00:00:00',
          time: '13:00',
          num_people: 8,
          status: 'received',
          deposits: [{ id: 'dep-1', amount: 20 }],
          notes: 'Dietary: vegan',
        },
        bookingStatus: 'received',
        next: { web: 'https://designmynight.com/complete/dep-1' },
      }),
    );

    const result = await clientWithFetch(fetchImpl).createBooking({
      venueId: VENUE_ID,
      firstName: 'Dan',
      lastName: 'Johnson',
      email: 'dan@example.com',
      phone: '+447700900000',
      numPeople: 8,
      type: BOOKING_TYPE_ID,
      date: '2018-04-19',
      time: '13:00',
      duration: 90,
      notes: 'Window table',
      dietaryNotes: 'vegan',
    });

    expect(result.booking.reference).toBe('DMN-9980140810');
    expect(result.bookingStatus).toBe('received');
    expect(result.handoffRequired).toBe(true);
    expect(result.handoffUrl).toContain('designmynight.com');
    const body = JSON.parse(calls[0]?.body || '{}') as Record<string, unknown>;
    expect(body.source).toBe('partner');
    expect(body.notes).toContain('Window table');
    expect(body.notes).toContain('Dietary: vegan');
    expect(body.duration).toBe(90);
    expect(calls[0]?.url).toBe(`${DESIGNMYNIGHT_DEFAULT_BASE_URL}/bookings`);
  });

  test('testConnection is a read-only availability probe', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({
        valid: false,
        action: 'reject',
        depositRequired: false,
        validation: {},
      }),
    );
    const result = await clientWithFetch(fetchImpl).testConnection(VENUE_ID);
    expect(result.ok).toBe(true);
    expect(result.httpStatus).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('/booking-availability');
    expect(calls[0]?.method).toBe('POST');
  });

  test('maps 429 rate limits, 401/403 auth, and timeouts without leaking credentials', async () => {
    const rate = mockFetch(() =>
      jsonResponse(
        { message: 'Too Many Requests' },
        {
          status: 429,
          headers: {
            'X-RateLimit-Limit': '100',
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '2026-03-16T18:00:00Z',
          },
        },
      ),
    );
    const rateErr = await clientWithFetch(rate.fetchImpl)
      .testConnection(VENUE_ID)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(isDesignMyNightError(rateErr)).toBe(true);
    expect((rateErr as DesignMyNightError).code).toBe('rate_limit');
    expect((rateErr as DesignMyNightError).status).toBe(429);
    expect((rateErr as DesignMyNightError).rateLimit?.reset).toBe('2026-03-16T18:00:00Z');
    expect((rateErr as DesignMyNightError).message).not.toContain(API_KEY);

    const auth = mockFetch(() => jsonResponse({ message: 'Unauthorized' }, { status: 401 }));
    const authErr = await clientWithFetch(auth.fetchImpl)
      .getBookingRules(VENUE_ID)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((authErr as DesignMyNightError).code).toBe('auth');

    const forbidden = mockFetch(() => jsonResponse({ message: 'Forbidden' }, { status: 403 }));
    const forbiddenErr = await clientWithFetch(forbidden.fetchImpl)
      .checkAvailability(VENUE_ID, {})
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((forbiddenErr as DesignMyNightError).code).toBe('auth');
    expect((forbiddenErr as DesignMyNightError).status).toBe(403);

    const timeoutFetch: typeof fetch = (_input, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortError = new Error('aborted');
          abortError.name = 'AbortError';
          reject(abortError);
        });
      });
    const timeoutErr = await clientWithFetch(timeoutFetch, 20)
      .createBooking({
        venueId: VENUE_ID,
        firstName: 'A',
        lastName: 'B',
        email: 'a@example.com',
        phone: '+447700900001',
        numPeople: 2,
        type: 't1',
        date: '2026-04-01',
        time: '18:00',
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((timeoutErr as DesignMyNightError).code).toBe('timeout');
    expect((timeoutErr as DesignMyNightError).message).not.toContain(API_KEY);
  });

  test('maps 4xx validation and 5xx/network failures', async () => {
    const validation = mockFetch(() => jsonResponse({ message: 'Bad request' }, { status: 400 }));
    const validationErr = await clientWithFetch(validation.fetchImpl)
      .createBooking({
        venueId: VENUE_ID,
        firstName: 'A',
        lastName: 'B',
        email: 'a@example.com',
        phone: '+447700900001',
        numPeople: 2,
        type: 't1',
        date: '2026-04-01',
        time: '18:00',
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((validationErr as DesignMyNightError).code).toBe('validation');

    const server = mockFetch(() => jsonResponse({ message: 'down' }, { status: 503 }));
    const serverErr = await clientWithFetch(server.fetchImpl)
      .testConnection(VENUE_ID)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((serverErr as DesignMyNightError).code).toBe('server');

    const network = mockFetch(() => {
      throw new TypeError('fetch failed');
    });
    const networkErr = await clientWithFetch(network.fetchImpl)
      .testConnection(VENUE_ID)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((networkErr as DesignMyNightError).code).toBe('network');
  });

  test('rejects construction without credentials', () => {
    expect(() => new DesignMyNightClient({ appId: '', apiKey: API_KEY })).toThrow(DesignMyNightError);
  });
});
