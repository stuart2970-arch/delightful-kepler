import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAccountOwnership, formatPounds } from '../src/lib/billing/account-ownership';
import { formatAssistantMessageHtml } from '../src/lib/chat/format-assistant-message-html';
import { handleEndOfCallReport } from '../src/lib/voice/end-of-call-report';

const root = process.cwd();
const PLAN = { name: 'Foundation Subscription', price_pence: 999 };

test.describe('G7 small tech debt and copy (STYL-283, 285, 297, 320, 321, 314, 286, 220, 387)', () => {
  test('STYL-220 plan header uses British copy without equals signs', () => {
    const result = buildAccountOwnership({
      plan: PLAN,
      catalog: [
        {
          id: 'google_calendar_addon',
          name: 'Google Calendar',
          category: 'google_calendar',
          monthly_price_pence: 499,
          is_active: true,
        },
      ],
      purchases: [{ addon_catalog_id: 'google_calendar_addon', is_active: true, price_paid_pence: 350 }],
      inclusions: [],
    });
    expect(result.heading).toBe('Current plan: Foundation + Google Calendar, £13.49 a month');
    expect(result.heading).not.toContain('=');

    const foundationOnly = buildAccountOwnership({ plan: PLAN, catalog: [], purchases: [], inclusions: [] });
    expect(foundationOnly.heading).toBe('Current plan: Foundation, £9.99 a month');
    expect(foundationOnly.heading).toContain(formatPounds(999));
  });

  test('STYL-286 dashboard and superadmin totals exclude preview sessions', () => {
    const dashboard = readFileSync(join(root, 'src/app/dashboard/page.tsx'), 'utf8');
    const connected = readFileSync(join(root, 'src/app/api/superadmin/connected-accounts/route.ts'), 'utf8');
    expect(dashboard).toContain("!sessionId.startsWith('preview-')");
    expect(dashboard).toContain('.in(\'conversation_id\', nonPreviewConversationIds)');
    expect(dashboard).toContain('countMessagesExcludingPreviewSessions');
    expect(dashboard).toContain('NON_PREVIEW_CONVERSATION_OR');
    expect(connected).toContain('countMessagesExcludingPreviewSessions');
  });

  test('STYL-387 assistant preview renders bold like the widget', () => {
    const html = formatAssistantMessageHtml('We offer **colour** and **cuts**.\n* Monday closed');
    expect(html).toContain('<strong>colour</strong>');
    expect(html).toContain('<strong>cuts</strong>');
    expect(html).toContain('* Monday closed');
    expect(html).not.toContain('**');
    const preview = readFileSync(join(root, 'src/components/dashboard-views/ReceptionistPreview.tsx'), 'utf8');
    expect(preview).toContain('formatAssistantMessageHtml');
    expect(preview).toContain('dangerouslySetInnerHTML');
  });

  test('STYL-320 BillingView keeps upgrade inside the iframe', () => {
    const billing = readFileSync(join(root, 'src/components/dashboard-views/BillingView.tsx'), 'utf8');
    expect(billing).toContain("setActiveTab('billing')");
    expect(billing).not.toContain('styleflo.ai/pricing');
    expect(billing).not.toContain('window.open');
  });

  test('STYL-321 inbound POST handler lives in src/lib/telephony', () => {
    const route = readFileSync(join(root, 'src/app/api/telephony/inbound/route.ts'), 'utf8');
    const flow = readFileSync(join(root, 'src/lib/telephony/inbound-flow.ts'), 'utf8');
    expect(route).toContain('@/lib/telephony/inbound-flow');
    expect(route).not.toContain('findTenantByDialledTwilioNumber');
    expect(flow).toContain('export async function handleInboundPost');
  });

  test('STYL-297 tenant DELETE does not null profiles.tenant_id', () => {
    const route = readFileSync(join(root, 'src/app/api/superadmin/tenants/[id]/route.ts'), 'utf8');
    expect(route).not.toContain('tenant_id: null');
  });

  test('STYL-285 removes dead BusinessOperatingHours component', () => {
    let found = false;
    try {
      readFileSync(join(root, 'src/components/dashboard-views/BusinessOperatingHours.tsx'), 'utf8');
      found = true;
    } catch {
      found = false;
    }
    expect(found).toBe(false);
  });

  test('STYL-283 apphosting comments document production App Hosting', () => {
    const base = readFileSync(join(root, 'apphosting.yaml'), 'utf8');
    const staging = readFileSync(join(root, 'apphosting.staging.yaml'), 'utf8');
    expect(base).toContain('Production Firebase App Hosting reads this file');
    expect(base).not.toContain('does NOT read this file');
    expect(staging).toContain('Meta Graph does not trim client_secret');
  });

  test('STYL-314 vapi ingest insert error returns 500 JSON without throwing', async () => {
    const tenantId = '10000000-0000-0000-0000-000000000002';
    const callId = `styl314-${Date.now()}`;
    const mockSupabase = {
      from(table: string) {
        if (table === 'vapi_call_ingest') {
          return {
            insert: async () => ({ error: { code: '42501', message: 'permission denied' } }),
            delete: () => ({ eq: async () => ({ error: null }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'usage_ledger') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    limit: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
              limit: async () => ({ data: [], error: null }),
              single: async () => ({ data: null, error: null }),
            }),
          }),
        };
      },
    };

    const response = await handleEndOfCallReport(
      {
        message: {
          type: 'end-of-call-report',
          call: {
            id: callId,
            type: 'inboundPhoneCall',
            metadata: { tenant_id: tenantId },
          },
          artifact: { transcript: 'AI: Hello' },
        },
      },
      { supabase: mockSupabase as never },
    );
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toContain('Could not store the call report');
  });
});