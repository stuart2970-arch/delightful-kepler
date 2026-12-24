import { test, expect } from '@playwright/test';
import { DESIGNMYNIGHT_BOOKING_MODE, DESIGNMYNIGHT_CONNECTIONS_TABLE } from '../../src/lib/designmynight';
import { saveDesignMyNightConnection, type DesignMyNightConnectionRow, type DesignMyNightStore } from '../../src/lib/designmynight';
import {
  bookDesignMyNightTable,
  checkDesignMyNightAvailability,
  dispatchDesignMyNightTools,
  minutesToAvailabilityHours,
} from '../../src/lib/booking/designmynight-flow';
import {
  parseBookTableTag,
  parseCheckTableAvailabilityTag,
} from '../../src/lib/booking/designmynight-tool-tags';
import { designMyNightSchedulingPromptRules } from '../../src/lib/booking/designmynight-prompt';
import { buildSmsSystemPrompt } from '../../src/lib/twilio-sms/prompt';
import { runSmsAssistantTurn } from '../../src/lib/twilio-sms/run-turn';
import { buildWhatsAppSystemPrompt } from '../../src/lib/channels/whatsapp-prompt';
import { runWhatsAppAssistantTurn } from '../../src/lib/channels/whatsapp-run-turn';
import { stripCustomerFacingTags } from '../../src/lib/chat/strip-customer-facing-tags';

const TENANT = '11111111-1111-4111-8111-111111111111';
const VENUE = 'venue-wave2-test';
const APP_ID = 'dmn-app-id-wave2';
const API_KEY = 'dmn-api-key-plaintext-never-store';
const DEFAULT_TYPE = 'lunch-type-id';

type FilterEq = Record<string, string>;

function envelope(payload: unknown, status = 200) {
  return { payload, status, statusText: status === 200 ? 'OK' : 'Error' };
}

function jsonResponse(
  payload: unknown,
  init?: { status?: number; headers?: Record<string, string> },
) {
  const status = init?.status ?? 200;
  return new Response(JSON.stringify(envelope(payload, status)), {
    status,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

function mockFetch(handler: (url: string, body: Record<string, unknown> | null) => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, body });
    return handler(url, body);
  };
  return { fetchImpl, calls };
}

function memoryConnectionStore(initial: DesignMyNightConnectionRow[] = []) {
  const rows = [...initial];
  const store: DesignMyNightStore = {
    from(table: string) {
      if (table !== DESIGNMYNIGHT_CONNECTIONS_TABLE) {
        throw new Error(`unexpected table ${table}`);
      }
      return {
        select() {
          return {
            eq(column: string, value: string) {
              const filters: FilterEq = { [column]: value };
              return {
                async maybeSingle() {
                  const row = rows.find((candidate) =>
                    Object.entries(filters).every(
                      ([key, expected]) =>
                        String((candidate as Record<string, unknown>)[key]) === expected,
                    ),
                  );
                  return { data: row ?? null, error: null };
                },
              };
            },
          };
        },
        upsert(payload: DesignMyNightConnectionRow) {
          const index = rows.findIndex((row) => row.tenant_id === payload.tenant_id);
          if (index >= 0) rows[index] = { ...rows[index], ...payload };
          else rows.push(payload);
          return Promise.resolve({ data: payload, error: null });
        },
        delete() {
          return {
            eq(column: string, value: string) {
              const next = rows.filter(
                (row) => String((row as Record<string, unknown>)[column]) !== value,
              );
              rows.splice(0, rows.length, ...next);
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  } as DesignMyNightStore;
  return { store, rows };
}

function memoryAppointments() {
  const rows: Array<Record<string, unknown>> = [];
  const store = {
    from(table: string) {
      if (table !== 'appointments') throw new Error(`unexpected table ${table}`);
      return {
        select() {
          const filters: FilterEq = {};
          const chain = {
            eq(column: string, value: string) {
              filters[column] = value;
              return chain;
            },
            async maybeSingle() {
              const row = rows.find((candidate) =>
                Object.entries(filters).every(
                  ([key, expected]) => String(candidate[key]) === expected,
                ),
              );
              return { data: row ?? null, error: null };
            },
          };
          return chain;
        },
        async insert(payload: Record<string, unknown>) {
          rows.push(payload);
          return { error: null };
        },
      };
    },
  };
  return { store, rows };
}

const field = (valid: boolean, extras: Record<string, unknown> = {}) => ({
  valid,
  errors: valid ? [] : [{ message: 'invalid' }],
  suggestedValues: extras.suggestedValues ?? [],
  rules: null,
  ...extras,
});

test.describe('DesignMyNight Wave 2 booking flow', () => {
  test.beforeAll(() => {
    if (!process.env.TOKEN_ENC_KEY) {
      process.env.TOKEN_ENC_KEY = 'designmynight_wave2_token_enc_key_32';
    }
  });

  test('converts duration minutes to availability hours', () => {
    expect(minutesToAvailabilityHours(90)).toBe(1.5);
    expect(minutesToAvailabilityHours(60)).toBe(1);
    expect(minutesToAvailabilityHours(undefined)).toBeUndefined();
  });

  test('parses JSON and comma table-booking tags', () => {
    const jsonCheck = parseCheckTableAvailabilityTag(
      'Checking now [CHECK_TABLE_AVAILABILITY: {"numPeople":4,"date":"2026-12-31","time":"19:00","durationMinutes":90}]',
    );
    expect(jsonCheck).toEqual({
      type: undefined,
      numPeople: 4,
      date: '2026-12-31',
      time: '19:00',
      durationMinutes: 90,
    });

    const commaBook = parseBookTableTag(
      '[BOOK_TABLE: Jane, Smith, jane@example.com, +447700900000, 4, lunch-type-id, 2026-12-31, 19:00, 90]',
    );
    expect(commaBook?.firstName).toBe('Jane');
    expect(commaBook?.numPeople).toBe(4);
    expect(commaBook?.durationMinutes).toBe(90);
  });

  test('strips DesignMyNight tags from customer-facing text', () => {
    const stripped = stripCustomerFacingTags(
      'One moment [CHECK_TABLE_AVAILABILITY: {"numPeople":2,"date":"2026-12-31","time":"18:00"}]',
      { trim: true },
    );
    expect(stripped).toBe('One moment');
    expect(stripped).not.toContain('CHECK_TABLE_AVAILABILITY');
  });

  test('prompts table booking instead of staff/service for DesignMyNight tenants', () => {
    const prompt = designMyNightSchedulingPromptRules({
      channel: 'chat',
      timezone: 'Europe/London',
      defaultBookingType: DEFAULT_TYPE,
    });
    expect(prompt).toContain('[CHECK_TABLE_AVAILABILITY');
    expect(prompt).toContain('[BOOK_TABLE');
    expect(prompt).toContain(DEFAULT_TYPE);
    expect(prompt).not.toContain('[CHECK_AVAILABILITY: StaffID');
    expect(prompt).toContain('enquiry pending confirmation');

    const sms = buildSmsSystemPrompt({
      botName: 'Bar',
      businessName: 'Bar',
      senderE164: '+447700900123',
      timezone: 'Europe/London',
      bookingMode: DESIGNMYNIGHT_BOOKING_MODE,
      bookingUrl: '',
      servicesContext: '[]',
      staffContext: '[]',
      knowledgeContext: '',
      designMyNightEnabled: true,
      defaultBookingType: DEFAULT_TYPE,
    });
    expect(sms).toContain('[CHECK_TABLE_AVAILABILITY');
    expect(sms).not.toContain('[CHECK_AVAILABILITY: StaffID');

    const calendarSms = buildSmsSystemPrompt({
      botName: 'Salon',
      businessName: 'Salon',
      senderE164: '+447700900123',
      timezone: 'Europe/London',
      bookingMode: 'single_calendar',
      bookingUrl: '',
      servicesContext: '[]',
      staffContext: '[]',
      knowledgeContext: '',
    });
    expect(calendarSms).toContain('[CHECK_AVAILABILITY');
    expect(calendarSms).not.toContain('[CHECK_TABLE_AVAILABILITY');

    const wa = buildWhatsAppSystemPrompt({
      agentName: 'Flo',
      agentRole: 'host',
      businessName: 'Bar',
      senderPhone: '+447700900123',
      timezone: 'Europe/London',
      bookingMode: DESIGNMYNIGHT_BOOKING_MODE,
      bookingUrl: '',
      servicesContext: '[]',
      staffContext: '[]',
      knowledgeContext: '',
      designMyNightEnabled: true,
      defaultBookingType: DEFAULT_TYPE,
    });
    expect(wa).toContain('[BOOK_TABLE');
  });
});

test.describe('DesignMyNight Wave 2 mocked HTTP outcomes', () => {
  test.beforeAll(() => {
    if (!process.env.TOKEN_ENC_KEY) {
      process.env.TOKEN_ENC_KEY = 'designmynight_wave2_token_enc_key_32';
    }
  });

  async function connectedDeps(fetchImpl: typeof fetch) {
    const { store } = memoryConnectionStore();
    await saveDesignMyNightConnection(
      TENANT,
      {
        venueId: VENUE,
        appId: APP_ID,
        apiKey: API_KEY,
        defaultBookingType: DEFAULT_TYPE,
      },
      { db: store },
    );
    const appointments = memoryAppointments();
    return {
      deps: { db: store, fetch: fetchImpl, appointments: appointments.store },
      appointments,
    };
  }

  test('accept availability then persist DMN- reference on booking', async () => {
    const { fetchImpl, calls } = mockFetch((url) => {
      if (url.includes('/booking-availability')) {
        return jsonResponse({
          valid: true,
          action: 'accept',
          depositRequired: false,
          validation: {},
        });
      }
      return jsonResponse({
        booking: {
          reference: 'DMN-9980140810',
          status: 'confirmed',
          venue_id: VENUE,
        },
        bookingStatus: 'confirmed',
      });
    });
    const { deps, appointments } = await connectedDeps(fetchImpl);

    const avail = await checkDesignMyNightAvailability(
      TENANT,
      { numPeople: 4, date: '2026-12-31', time: '19:00', durationMinutes: 90 },
      { deps },
    );
    expect(avail.kind).toBe('available');
    expect(avail.customerText).toContain('available');
    expect(avail.customerText).not.toContain('enquiry');
    expect(calls[0]?.body?.duration).toBe(1.5);
    expect(calls[0]?.body?.type).toBe(DEFAULT_TYPE);

    const booked = await bookDesignMyNightTable(
      TENANT,
      {
        firstName: 'Jane',
        lastName: 'Smith',
        email: 'jane@example.com',
        phone: '+447700900000',
        numPeople: 4,
        date: '2026-12-31',
        time: '19:00',
        durationMinutes: 90,
      },
      { deps, timezone: 'Europe/London' },
    );
    expect(booked.booked).toBe(true);
    expect(booked.kind).toBe('booked');
    expect(booked.reference).toBe('DMN-9980140810');
    expect(booked.customerText).toContain('DMN-9980140810');
    expect(appointments.rows).toHaveLength(1);
    expect(appointments.rows[0]?.designmynight_reference).toBe('DMN-9980140810');
    expect(appointments.rows[0]?.staff_id).toBeNull();
    const createBody = calls.find((call) => call.url.endsWith('/bookings'))?.body;
    expect(createBody?.duration).toBe(90);
  });

  test('enquire wording is never confirmed and still persists the reference', async () => {
    const { fetchImpl } = mockFetch((url) => {
      if (url.includes('/booking-availability')) {
        return jsonResponse({
          valid: true,
          action: 'enquire',
          depositRequired: false,
          validation: {},
        });
      }
      return jsonResponse({
        booking: { reference: 'DMN-ENQ-1', status: 'enquiry' },
        bookingStatus: 'enquiry',
      });
    });
    const { deps, appointments } = await connectedDeps(fetchImpl);

    const avail = await checkDesignMyNightAvailability(
      TENANT,
      { numPeople: 8, date: '2026-12-31', time: '20:00' },
      { deps },
    );
    expect(avail.kind).toBe('enquire');
    expect(avail.customerText.toLowerCase()).toContain('enquiry');
    expect(avail.customerText.toLowerCase()).toContain('not confirmed');
    expect(avail.booked).toBe(false);

    const booked = await bookDesignMyNightTable(
      TENANT,
      {
        firstName: 'Dan',
        lastName: 'Johnson',
        email: 'dan@example.com',
        phone: '+447700900001',
        numPeople: 8,
        date: '2026-12-31',
        time: '20:00',
      },
      { deps },
    );
    expect(booked.booked).toBe(false);
    expect(booked.kind).toBe('enquiry_submitted');
    expect(booked.customerText.toLowerCase()).toContain('not confirmed');
    expect(booked.customerText).toContain('DMN-ENQ-1');
    expect(appointments.rows[0]?.designmynight_reference).toBe('DMN-ENQ-1');
  });

  test('depositRequired returns a DesignMyNight handoff URL and never books', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({
        valid: true,
        action: 'accept',
        depositRequired: true,
        next: { web: 'https://designmynight.com/pay/abc' },
        validation: {},
      }),
    );
    const { deps, appointments } = await connectedDeps(fetchImpl);
    const result = await dispatchDesignMyNightTools({
      tenantId: TENANT,
      rawText:
        '[BOOK_TABLE: {"firstName":"Jane","lastName":"Smith","email":"jane@example.com","phone":"+447700900000","numPeople":4,"date":"2026-12-31","time":"19:00"}]',
      deps,
    });
    expect(result.booked).toBe(false);
    expect(result.kind).toBe('handoff');
    expect(result.customerText).toContain('https://designmynight.com/pay/abc');
    expect(result.customerText.toLowerCase()).toContain('deposit');
    expect(appointments.rows).toHaveLength(0);
    expect(calls.some((call) => call.url.endsWith('/bookings'))).toBe(false);
  });

  test('reject surfaces suggested alternative times and party sizes', async () => {
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({
        valid: false,
        action: 'reject',
        depositRequired: false,
        validation: {
          time: field(false, {
            suggestedValues: [
              { value: '19:30', valid: true, message: null },
              { value: '20:00', valid: true, message: '20:00 is free' },
            ],
          }),
          num_people: field(false, {
            suggestedValues: [{ value: 6, valid: true, message: null }],
          }),
        },
      }),
    );
    const { deps } = await connectedDeps(fetchImpl);
    const result = await checkDesignMyNightAvailability(
      TENANT,
      { numPeople: 12, date: '2026-12-31', time: '19:00' },
      { deps },
    );
    expect(result.kind).toBe('reject');
    expect(result.customerText).toContain('not available');
    expect(result.customerText).toContain('19:30');
    expect(result.customerText).toContain('20:00');
    expect(result.customerText).toContain('6');
  });

  test('rate limit 429 is handled without leaking credentials', async () => {
    const logs: string[] = [];
    const warn = console.warn;
    const error = console.error;
    console.warn = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({ message: 'Too many requests' }, { status: 429, headers: { 'x-ratelimit-reset': '3600' } }),
    );
    try {
      const { deps } = await connectedDeps(fetchImpl);
      const result = await checkDesignMyNightAvailability(
        TENANT,
        { numPeople: 2, date: '2026-12-31', time: '18:00' },
        { deps },
      );
      expect(result.kind).toBe('error');
      expect(result.customerText.toLowerCase()).toContain('busy');
      expect(result.customerText).not.toContain(API_KEY);
      expect(logs.join('\n')).not.toContain(API_KEY);
    } finally {
      console.warn = warn;
      console.error = error;
    }
  });

  test('SMS and WhatsApp turns route BOOK_TABLE instead of calendar booking', async () => {
    const { fetchImpl } = mockFetch((url) => {
      if (url.includes('/booking-availability')) {
        return jsonResponse({
          valid: true,
          action: 'accept',
          depositRequired: false,
          validation: {},
        });
      }
      return jsonResponse({
        booking: { reference: 'DMN-SMS-1', status: 'confirmed' },
        bookingStatus: 'confirmed',
      });
    });
    const { deps, appointments } = await connectedDeps(fetchImpl);
    const bookTag =
      '[BOOK_TABLE: {"firstName":"Jane","lastName":"Smith","email":"jane@example.com","phone":"+447700900123","numPeople":4,"date":"2026-12-31","time":"19:00","durationMinutes":90}]';

    const sms = await runSmsAssistantTurn({
      promptContext: {
        botName: 'Bar',
        businessName: 'Bar',
        senderE164: '+447700900123',
        timezone: 'Europe/London',
        bookingMode: DESIGNMYNIGHT_BOOKING_MODE,
        bookingUrl: '',
        servicesContext: '[]',
        staffContext: '[]',
        knowledgeContext: '',
        designMyNightEnabled: true,
        defaultBookingType: DEFAULT_TYPE,
      },
      tenantId: TENANT,
      history: [],
      inboundText: 'Book a table for 4 tomorrow at 7pm',
      senderE164: '+447700900123',
      timezone: 'Europe/London',
      bookingUrl: '',
      hasBookingCapabilities: true,
      serviceNameForId: () => '',
      staffNameForId: () => '',
      mockModelReply: `One moment while I book that.\n${bookTag}`,
      designMyNightDeps: deps,
    });
    expect(sms.booked).toBe(true);
    expect(sms.customerText).toContain('DMN-SMS-1');
    expect(sms.customerText).not.toContain('[BOOK_TABLE');
    expect(appointments.rows[0]?.designmynight_reference).toBe('DMN-SMS-1');

    const wa = await runWhatsAppAssistantTurn({
      promptContext: {
        agentName: 'Flo',
        agentRole: 'host',
        businessName: 'Bar',
        senderPhone: '+447700900123',
        timezone: 'Europe/London',
        bookingMode: DESIGNMYNIGHT_BOOKING_MODE,
        bookingUrl: '',
        servicesContext: '[]',
        staffContext: '[]',
        knowledgeContext: '',
        designMyNightEnabled: true,
        defaultBookingType: DEFAULT_TYPE,
      },
      tenantId: TENANT,
      history: [],
      inboundText: 'Table for 4',
      senderPhone: '+447700900123',
      timezone: 'Europe/London',
      bookingUrl: '',
      hasBookingCapabilities: true,
      serviceNameForId: () => '',
      staffNameForId: () => '',
      mockModelReply:
        'Let me check.\n[CHECK_TABLE_AVAILABILITY: {"numPeople":4,"date":"2026-12-31","time":"19:00"}]',
      designMyNightDeps: deps,
    });
    expect(wa.booked).toBe(false);
    expect(wa.customerText.toLowerCase()).toContain('available');
    expect(wa.customerText).not.toContain('CHECK_TABLE_AVAILABILITY');
  });
});
