import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendDirectTwilioSms } from '@/lib/twilio-sms';
import {
  SMS_OPT_IN_KEYWORDS,
  SMS_OPT_OUT_KEYWORDS,
  classifySmsComplianceKeyword,
  isSmsOptedOut,
  liftSmsOptOut,
  normaliseSmsPhone,
  recordSmsOptOut,
} from '@/lib/twilio-sms/opt-out';

type Row = Record<string, unknown>;

/**
 * Minimal PostgREST stand-in for the opt-out table and tenant phone lookup.
 */
function memorySupabase(tables: Record<string, Row[]>): SupabaseClient {
  return {
    from(table: string) {
      if (!tables[table]) tables[table] = [];
      const rows = tables[table];
      const filters: Array<(row: Row) => boolean> = [];
      let pendingUpdate: Row | null = null;

      const builder = {
        select() {
          return builder;
        },
        eq(column: string, value: unknown) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        is(column: string, value: unknown) {
          filters.push((row) => (value === null ? row[column] == null : row[column] === value));
          return builder;
        },
        limit() {
          return builder;
        },
        async maybeSingle() {
          const found = rows.filter((row) => filters.every((predicate) => predicate(row)));
          return { data: found[0] ?? null, error: null };
        },
        upsert(row: Row) {
          const index = rows.findIndex(
            (existing) =>
              existing.tenant_id === row.tenant_id && existing.customer_phone_e164 === row.customer_phone_e164,
          );
          if (index >= 0) rows[index] = { ...rows[index], ...row };
          else rows.push({ id: `row-${rows.length + 1}`, ...row });
          return Promise.resolve({ error: null });
        },
        update(patch: Row) {
          pendingUpdate = patch;
          return builder;
        },
        then(
          resolve: (value: { data: Row[]; error: null }) => void,
          reject?: (reason: unknown) => void,
        ) {
          try {
            if (pendingUpdate) {
              for (const row of rows) {
                if (filters.every((predicate) => predicate(row))) Object.assign(row, pendingUpdate);
              }
              pendingUpdate = null;
              resolve({ data: [], error: null });
              return;
            }
            resolve({ data: rows.filter((row) => filters.every((predicate) => predicate(row))), error: null });
          } catch (err) {
            reject?.(err);
          }
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
}

const tenantId = '10000000-0000-0000-0000-000000000001';
const businessNumber = '+447446900875';
const customer = '+447700900462';

test.describe('STYL-462 SMS opt-out helpers', () => {
  test('normalises UK mobiles onto one E.164 key', () => {
    expect(normaliseSmsPhone('+44 7700 900462')).toBe('+447700900462');
    expect(normaliseSmsPhone('07700900462')).toBe('+447700900462');
    expect(normaliseSmsPhone('447700900462')).toBe('+447700900462');
    expect(normaliseSmsPhone('00447700900462')).toBe('+447700900462');
    expect(normaliseSmsPhone('')).toBeNull();
  });

  test('matches whole opt-out and opt-in keywords only', () => {
    for (const keyword of SMS_OPT_OUT_KEYWORDS) {
      expect(classifySmsComplianceKeyword(keyword)).toBe('opt_out');
      expect(classifySmsComplianceKeyword(`  ${keyword.toLowerCase()}  `)).toBe('opt_out');
    }
    for (const keyword of SMS_OPT_IN_KEYWORDS) {
      expect(classifySmsComplianceKeyword(keyword)).toBe('opt_in');
      expect(classifySmsComplianceKeyword(keyword.toLowerCase())).toBe('opt_in');
    }
    expect(classifySmsComplianceKeyword('STOP please')).toBeNull();
    expect(classifySmsComplianceKeyword('please STOP')).toBeNull();
    expect(classifySmsComplianceKeyword('STOP.')).toBeNull();
    expect(classifySmsComplianceKeyword('YES please')).toBeNull();
  });

  test('isSmsOptedOut follows the tenant or the business number until START', async () => {
    const tables: Record<string, Row[]> = { sms_opt_outs: [], tenants: [] };
    const supabase = memorySupabase(tables);

    expect(await isSmsOptedOut(tenantId, customer, supabase)).toBe(false);

    await recordSmsOptOut(supabase, {
      tenantId,
      businessNumber,
      customerPhone: '07700900462',
      reason: 'stop',
    });
    expect(await isSmsOptedOut(tenantId, customer, supabase)).toBe(true);
    expect(await isSmsOptedOut(businessNumber, '07700900462', supabase)).toBe(true);
    expect(await isSmsOptedOut('10000000-0000-0000-0000-000000000002', customer, supabase)).toBe(false);

    await liftSmsOptOut(supabase, { tenantId, customerPhone: customer });
    expect(await isSmsOptedOut(tenantId, customer, supabase)).toBe(false);

    await recordSmsOptOut(supabase, {
      tenantId,
      businessNumber,
      customerPhone: customer,
      reason: 'twilio_21610',
    });
    expect(tables.sms_opt_outs).toHaveLength(1);
    expect(tables.sms_opt_outs[0]?.reason).toBe('twilio_21610');
    expect(tables.sms_opt_outs[0]?.lifted_at).toBeNull();
  });

  test('proactive sends skip an opted-out number and do not call Twilio', async () => {
    const supabase = memorySupabase({
      sms_opt_outs: [
        {
          id: 'row-1',
          tenant_id: tenantId,
          business_phone_e164: businessNumber,
          customer_phone_e164: customer,
          reason: 'stop',
          lifted_at: null,
        },
      ],
      tenants: [],
    });
    let calls = 0;

    const result = await sendDirectTwilioSms(
      { from: businessNumber, to: customer, body: 'Reminder from Acme', tenantId },
      undefined,
      {
        supabase,
        createMessage: async () => {
          calls += 1;
          return { sid: 'SM_should_not_send' };
        },
      },
    );

    expect(result.success).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('sms_opt_out');
    expect(calls).toBe(0);
  });

  test('Twilio 21610 is stored and the next proactive send is skipped', async () => {
    const tables: Record<string, Row[]> = { sms_opt_outs: [], tenants: [] };
    const supabase = memorySupabase(tables);
    let calls = 0;

    const blocked = await sendDirectTwilioSms(
      { from: businessNumber, to: customer, body: 'Reminder from Acme', tenantId },
      undefined,
      {
        supabase,
        createMessage: async () => {
          calls += 1;
          const error = new Error('Unable to create record: Attempt to send to unsubscribed recipient') as Error & {
            code: number;
          };
          error.code = 21610;
          throw error;
        },
      },
    );

    expect(blocked.success).toBe(false);
    expect(blocked.reason).toBe('twilio_21610');
    expect(calls).toBe(1);
    expect(await isSmsOptedOut(tenantId, customer, supabase)).toBe(true);

    const second = await sendDirectTwilioSms(
      { from: businessNumber, to: customer, body: 'Reminder from Acme', tenantId },
      undefined,
      {
        supabase,
        createMessage: async () => {
          calls += 1;
          return { sid: 'SM_should_not_send' };
        },
      },
    );
    expect(second.reason).toBe('sms_opt_out');
    expect(calls).toBe(1);
  });

  test('a clear number is handed to the injected sender once', async () => {
    const supabase = memorySupabase({ sms_opt_outs: [], tenants: [] });
    const bodies: string[] = [];

    const result = await sendDirectTwilioSms(
      { from: businessNumber, to: customer, body: 'Reminder: 14:30 *today*', tenantId },
      undefined,
      {
        supabase,
        createMessage: async (args) => {
          bodies.push(args.body);
          return { sid: 'SM_mock' };
        },
      },
    );

    expect(result.success).toBe(true);
    expect(result.messageSid).toBe('SM_mock');
    expect(result.segments).toBe(1);
    expect(bodies).toEqual(['Reminder: 14:30 *today*']);
  });
});
