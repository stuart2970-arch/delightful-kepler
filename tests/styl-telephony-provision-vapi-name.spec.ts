import { test, expect } from '@playwright/test';
import { handleProvisionPost } from '../src/app/api/telephony/provision/route';
import type { ProvisionDeps, ProvisionTwilioClient } from '../src/lib/telephony/provision-flow';
import {
  VAPI_PHONE_DISPLAY_NAME_MAX_LENGTH,
  TELEPHONY_PROVISION_USER_ERROR,
  buildVapiPhoneImportPayload,
  formatVapiPhoneDisplayName,
  importTwilioNumberToVapi,
  trimVapiErrorBodyForLog,
} from '../src/lib/telephony/provision-safety';

const FULL_UUID_TENANT = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

test.describe('Telephony provision: Vapi display name and unwind hygiene', () => {
  test('a full UUID tenant id yields a Vapi phone name of 40 characters or fewer', () => {
    expect(FULL_UUID_TENANT).toHaveLength(36);
    const name = formatVapiPhoneDisplayName(FULL_UUID_TENANT);
    expect(name.length).toBeLessThanOrEqual(VAPI_PHONE_DISPLAY_NAME_MAX_LENGTH);
    expect(name).toBe('StyleFlo a1b2c3d4');
    const payload = buildVapiPhoneImportPayload({
      phoneNumber: '+447700900123',
      twilioAccountSid: 'ACmock',
      twilioAuthToken: 'token',
      tenantId: FULL_UUID_TENANT,
      appUrl: 'https://staging.styleflo.ai',
      webhookSecret: 'hook-secret',
    });
    expect((payload.name as string).length).toBeLessThanOrEqual(VAPI_PHONE_DISPLAY_NAME_MAX_LENGTH);
  });

  test('trimVapiErrorBodyForLog redacts secrets from vendor error bodies', () => {
    const raw = '{"message":"bad","twilioAuthToken":"super-secret","authorization":"Bearer sk_live_abc"}';
    const trimmed = trimVapiErrorBodyForLog(raw);
    expect(trimmed).not.toContain('super-secret');
    expect(trimmed).not.toContain('sk_live_abc');
    expect(trimmed).toContain('[redacted]');
  });

  test('importTwilioNumberToVapi logs trimmed bodies and never returns token details', async () => {
    const logs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join(' '));
    };
    try {
      const result = await importTwilioNumberToVapi({
        payload: { name: 'StyleFlo test' },
        apiKey: 'safe-test-vapi-private-key-should-not-appear',
        fetchImpl: async () =>
          new Response('{"twilioAuthToken":"leaked-token","error":"name too long"}', { status: 400 }),
      });
      expect(result.ok).toBe(false);
      const joined = logs.join('\n');
      expect(joined).not.toContain('safe-test-vapi-private-key');
      expect(joined).not.toContain('leaked-token');
      expect(joined).toContain('[redacted]');
    } finally {
      console.error = original;
    }
  });

  test('mock Vapi rejects import names over 40 characters but accepts the short StyleFlo name', async () => {
    const longName = `StyleFlo Tenant ${FULL_UUID_TENANT}`;
    expect(longName.length).toBeGreaterThan(VAPI_PHONE_DISPLAY_NAME_MAX_LENGTH);

    const shortPayload = buildVapiPhoneImportPayload({
      phoneNumber: '+447700900123',
      twilioAccountSid: 'ACmock',
      twilioAuthToken: 'token',
      tenantId: FULL_UUID_TENANT,
      appUrl: 'https://staging.styleflo.ai',
      webhookSecret: 'hook-secret',
    });

    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as { name?: string };
      if ((body.name || '').length > VAPI_PHONE_DISPLAY_NAME_MAX_LENGTH) {
        return new Response(JSON.stringify({ message: 'name must be shorter' }), { status: 400 });
      }
      return new Response(JSON.stringify({ id: 'vapi_phone_ok' }), { status: 200 });
    };

    const rejected = await importTwilioNumberToVapi({
      payload: { ...shortPayload, name: longName },
      apiKey: 'safe-test-key',
      fetchImpl,
    });
    expect(rejected.ok).toBe(false);

    const accepted = await importTwilioNumberToVapi({
      payload: shortPayload,
      apiKey: 'safe-test-key',
      fetchImpl,
    });
    expect(accepted.ok).toBe(true);
    expect(accepted.id).toBe('vapi_phone_ok');
  });
});

const ROUTE_TENANT = '10000000-0000-0000-0000-000000000002';
const ROUTE_USER = 'user-provision-vapi-name';

function createProvisionHarness(opts?: {
  failVapiImport?: boolean;
  failTwilioRelease?: boolean;
  seedPurchase?: Record<string, unknown>;
}) {
  const purchases: Array<Record<string, unknown>> = [];
  const tenants = [{
    id: ROUTE_TENANT,
    has_landline: true,
    has_mobile: false,
    twilio_shadow_number: null,
    twilio_mobile_number: null,
  }];
  const addons = [{
    tenant_id: ROUTE_TENANT,
    addon_catalog_id: 'landline_addon',
    is_active: true,
    subscription_status: 'active',
  }];
  const profiles = [{ id: ROUTE_USER, tenant_id: ROUTE_TENANT, is_super_admin: false }];
  let vapiImportAttempts = 0;

  function rowsFor(name: string): Array<Record<string, unknown>> {
    if (name === 'tenant_phone_number_purchases') return purchases;
    if (name === 'tenants') return tenants;
    if (name === 'tenant_active_addons') return addons;
    if (name === 'profiles') return profiles;
    return [];
  }

  function rowMatches(row: Record<string, unknown>, filters: Array<[string, string, unknown]>) {
    return filters.every(([op, col, val]) => {
      if (op === 'eq') return row[col] === val;
      if (op === 'in') return Array.isArray(val) && val.includes(row[col]);
      if (op === 'neq') return row[col] !== val;
      if (op === 'lt') return (row[col] as string) < (val as string);
      return true;
    });
  }

  function from(name: string) {
    const filters: Array<[string, string, unknown]> = [];
    const matched = () => rowsFor(name).filter((row) => rowMatches(row, filters));
    const api: Record<string, unknown> = {
      select: () => api,
      eq: (column: string, value: string) => {
        filters.push(['eq', column, value]);
        return api;
      },
      in: (column: string, values: string[]) => {
        filters.push(['in', column, values]);
        return api;
      },
      neq: (column: string, value: string) => {
        filters.push(['neq', column, value]);
        return api;
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve({ data: matched(), error: null }).then(resolve, reject);
      },
      async single() {
        return { data: matched()[0] || null, error: null };
      },
      async maybeSingle() {
        return { data: matched()[0] || null, error: null };
      },
      async insert(row: Record<string, unknown>) {
        const store = rowsFor(name);
        if (store.some((item) => item.tenant_id === row.tenant_id)) {
          return { error: { code: '23505', message: 'duplicate key' } };
        }
        store.push({ created_at: new Date().toISOString(), ...row });
        return { error: null };
      },
      update(row: Record<string, unknown>) {
        const updateFilters: Array<[string, string, unknown]> = [];
        const chain: Record<string, unknown> = {
          eq(column: string, value: string) {
            updateFilters.push(['eq', column, value]);
            return chain;
          },
          async then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
            const hits = rowsFor(name).filter((item) => rowMatches(item, updateFilters));
            for (const item of hits) Object.assign(item, row);
            return Promise.resolve({ data: hits, error: null }).then(resolve, reject);
          },
        };
        return chain;
      },
      delete() {
        const deleteFilters: Array<[string, string, unknown]> = [];
        const apply = async () => {
          const store = rowsFor(name);
          const removed: Array<Record<string, unknown>> = [];
          for (let index = store.length - 1; index >= 0; index -= 1) {
            const item = store[index];
            const ok = deleteFilters.every(([op, column, value]) => {
              if (op === 'eq') return item[column] === value;
              if (op === 'neq') return item[column] !== value;
              return true;
            });
            if (ok) {
              removed.unshift(store[index]);
              store.splice(index, 1);
            }
          }
          return { data: removed, error: null };
        };
        const chain: Record<string, unknown> = {
          eq(column: string, value: string) {
            deleteFilters.push(['eq', column, value]);
            return chain;
          },
          neq(column: string, value: string) {
            deleteFilters.push(['neq', column, value]);
            return chain;
          },
          select: apply,
          then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
            return apply().then(resolve, reject);
          },
        };
        return chain;
      },
    };
    return api;
  }

  const incoming = ((sid: string) => ({
    remove: async () => {
      if (opts?.failTwilioRelease) throw new Error('release failed');
      return { sid };
    },
  })) as ProvisionTwilioClient['incomingPhoneNumbers'];
  (incoming as { list: ProvisionTwilioClient['incomingPhoneNumbers']['list'] }).list = async () => [];
  (incoming as { create: ProvisionTwilioClient['incomingPhoneNumbers']['create'] }).create = async (params: {
    phoneNumber?: string;
  }) => ({
    sid: 'PNvapiNameTest',
    phoneNumber: params?.phoneNumber || '+441234567890',
  });

  const client: ProvisionTwilioClient = {
    availablePhoneNumbers: () => ({
      mobile: { list: async () => [{ phoneNumber: '+447700900001' }] },
      local: { list: async () => [{ phoneNumber: '+441234567890' }] },
    }),
    incomingPhoneNumbers: incoming,
  };

  if (opts?.seedPurchase) {
    purchases.push({ ...opts.seedPurchase });
  }

  const fetchImpl: typeof fetch = async (url, init) => {
    const target = String(url);
    if (target.includes('/org')) {
      return new Response(JSON.stringify({ id: 'org' }), { status: 200 });
    }
    if (target.endsWith('/phone-number') && (init?.method || 'GET') === 'POST') {
      vapiImportAttempts += 1;
      if (opts?.failVapiImport) {
        return new Response(JSON.stringify({ message: 'name too long' }), { status: 400 });
      }
      const body = JSON.parse(String(init?.body || '{}')) as { name?: string };
      if ((body.name || '').length > VAPI_PHONE_DISPLAY_NAME_MAX_LENGTH) {
        return new Response(JSON.stringify({ message: 'name too long' }), { status: 400 });
      }
      return new Response(JSON.stringify({ id: 'vapi_retry_ok' }), { status: 200 });
    }
    return new Response('no', { status: 404 });
  };

  const deps: ProvisionDeps = {
    env: {
      VOICE_ENABLED: 'true',
      VAPI_API_KEY: 'safe-test-vapi-private-key',
      NEXT_PUBLIC_VAPI_PUBLIC_KEY: 'safe-test-vapi-public-key',
      VAPI_MASTER_ASSISTANT_ID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      VAPI_WEBHOOK_SECRET: 'hook-secret',
      APP_URL: 'https://staging.styleflo.ai',
      TWILIO_ACCOUNT_SID: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      TWILIO_AUTH_TOKEN: 'twilio-auth-token-for-tests',
      VENDOR_FETCH_TIMEOUT_MS: '40',
    },
    fetchImpl,
    getUser: async () => ({ id: ROUTE_USER }),
    userSupabase: { from } as ProvisionDeps['userSupabase'],
    adminSupabase: { from } as ProvisionDeps['adminSupabase'],
    createTwilio: () => client,
  };

  return { deps, purchases, getVapiImportAttempts: () => vapiImportAttempts };
}

function provisionRequest() {
  return new Request('http://localhost:3001/api/telephony/provision', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer test' },
    body: JSON.stringify({ tenant_id: ROUTE_TENANT, number_type: 'mobile' }),
  });
}

test.describe('Telephony provision route: import failure and orphan retry', () => {
  test('Vapi import failure with Twilio release clears the reservation and allows retry', async () => {
    const first = createProvisionHarness({ failVapiImport: true });
    const failRes = await handleProvisionPost(provisionRequest(), first.deps);
    expect(failRes.status).toBe(502);
    const failBody = await failRes.json();
    expect(failBody.error).toBe(TELEPHONY_PROVISION_USER_ERROR);
    expect(JSON.stringify(failBody)).not.toMatch(/vapi|twilio/i);
    expect(first.purchases).toHaveLength(0);

    const second = createProvisionHarness();
    const okRes = await handleProvisionPost(provisionRequest(), second.deps);
    expect(okRes.status).toBe(200);
    expect(second.purchases.filter((row) => row.status === 'active')).toHaveLength(1);
  });

  test('Twilio release failure during unwind leaves an orphan reservation', async () => {
    const { deps, purchases } = createProvisionHarness({
      failVapiImport: true,
      failTwilioRelease: true,
    });
    const res = await handleProvisionPost(provisionRequest(), deps);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe(TELEPHONY_PROVISION_USER_ERROR);
    expect(purchases).toHaveLength(1);
    expect(purchases[0].status).toBe('orphan');
  });

  test('orphan reservation can be reclaimed when Twilio no longer owns the number', async () => {
    const { deps, purchases } = createProvisionHarness({
      seedPurchase: {
        tenant_id: ROUTE_TENANT,
        status: 'orphan',
        phone_number: '+441234567890',
        twilio_sid: 'PNold',
        created_at: new Date().toISOString(),
      },
    });
    const res = await handleProvisionPost(provisionRequest(), deps);
    expect(res.status).toBe(200);
    expect(purchases.filter((row) => row.status === 'active')).toHaveLength(1);
    expect(purchases.some((row) => row.status === 'orphan')).toBe(false);
  });
});