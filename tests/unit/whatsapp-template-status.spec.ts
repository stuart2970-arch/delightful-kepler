import { test, expect } from '@playwright/test';
import {
  applyTemplateStatusUpdate,
  mergeTemplateStatuses,
  parseStoredTemplateStatuses,
  parseTemplateStatusUpdate,
} from '@/lib/channels/whatsapp-template-status';

test.describe('WA-8 WhatsApp template status helpers', () => {
  test('parses approved, rejected, paused and pending Meta events', () => {
    for (const event of ['APPROVED', 'REJECTED', 'PAUSED', 'PENDING']) {
      const parsed = parseTemplateStatusUpdate('waba_owner', {
        event,
        message_template_name: 'booking_link',
        message_template_language: 'en_GB',
        reason: 'NONE',
      });
      expect(parsed).toEqual({
        wabaId: 'waba_owner',
        templateName: 'booking_link',
        language: 'en_GB',
        status: event,
        reason: null,
      });
    }
  });

  test('rejects a status update that has no WABA or template name', () => {
    expect(parseTemplateStatusUpdate('', { event: 'APPROVED', message_template_name: 'booking_link' })).toBeNull();
    expect(parseTemplateStatusUpdate('waba_owner', { event: 'APPROVED' })).toBeNull();
  });

  test('parses other valid Meta template languages and rejects invalid language codes', () => {
    expect(parseTemplateStatusUpdate('waba_owner', {
      event: 'PENDING',
      message_template_name: 'booking_link',
      message_template_language: 'fr',
    })?.language).toBe('fr');
    expect(parseTemplateStatusUpdate('waba_owner', {
      event: 'APPROVED',
      message_template_name: 'booking_link',
      message_template_language: 'pt_BR',
    })?.language).toBe('pt_BR');
    expect(parseTemplateStatusUpdate('waba_owner', {
      event: 'APPROVED',
      message_template_name: 'booking_link',
      message_template_language: 'not a language',
    })).toBeNull();
  });

  test('stored statuses keep only named Meta values', () => {
    expect(parseStoredTemplateStatuses({
      booking_link: 'approved',
      'bad-name': 'REJECTED',
      appointment_reminder: '',
    })).toEqual({ booking_link: 'APPROVED' });
  });

  test('live Meta statuses overwrite stored values for the same template', () => {
    expect(mergeTemplateStatuses(
      { booking_link: 'PENDING', missed_call_followup: 'REJECTED' },
      { booking_link: 'APPROVED' },
    )).toEqual({
      booking_link: 'APPROVED',
      missed_call_followup: 'REJECTED',
    });
  });

  test('applyTemplateStatusUpdate writes only the matching WABA account', async () => {
    const rows = [
      {
        id: 'acct-owner',
        tenant_id: 'tenant-owner',
        waba_id: 'waba-owner',
        starter_template_statuses: { booking_link: 'PENDING' },
      },
      {
        id: 'acct-other',
        tenant_id: 'tenant-other',
        waba_id: 'waba-other',
        starter_template_statuses: { booking_link: 'PENDING' },
      },
    ];
    const updates: Array<{ id: string; tenantId: string; statuses: Record<string, string> }> = [];

    const supabaseAdmin = {
      from() {
        return {
          select() {
            return {
              async eq(_column: string, wabaId: string) {
                return { data: rows.filter((row) => row.waba_id === wabaId), error: null };
              },
            };
          },
          update(values: { starter_template_statuses: Record<string, string> }) {
            return {
              eq(_idColumn: string, id: string) {
                return {
                  async eq(_tenantColumn: string, tenantId: string) {
                    updates.push({ id, tenantId, statuses: values.starter_template_statuses });
                    const row = rows.find((item) => item.id === id && item.tenant_id === tenantId);
                    if (row) row.starter_template_statuses = values.starter_template_statuses;
                    return { error: null };
                  },
                };
              },
            };
          },
        };
      },
    };

    const result = await applyTemplateStatusUpdate(supabaseAdmin, {
      wabaId: 'waba-owner',
      templateName: 'booking_link',
      language: 'en_GB',
      status: 'REJECTED',
      reason: 'INVALID_FORMAT',
    });

    expect(result.updatedTenantIds).toEqual(['tenant-owner']);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ id: 'acct-owner', tenantId: 'tenant-owner' });
    expect(rows[0].starter_template_statuses).toEqual({ booking_link: 'REJECTED' });
    expect(rows[1].starter_template_statuses).toEqual({ booking_link: 'PENDING' });
  });

  test('stores another valid language without overwriting the en_GB dashboard status', async () => {
    const rows = [
      {
        id: 'acct-owner',
        tenant_id: 'tenant-owner',
        waba_id: 'waba-owner',
        starter_template_statuses: { booking_link: 'APPROVED' },
      },
    ];

    const supabaseAdmin = {
      from() {
        return {
          select() {
            return {
              async eq(_column: string, wabaId: string) {
                return { data: rows.filter((row) => row.waba_id === wabaId), error: null };
              },
            };
          },
          update(values: { starter_template_statuses: Record<string, string> }) {
            return {
              eq(_idColumn: string, id: string) {
                return {
                  async eq(_tenantColumn: string, tenantId: string) {
                    const row = rows.find((item) => item.id === id && item.tenant_id === tenantId);
                    if (row) row.starter_template_statuses = values.starter_template_statuses;
                    return { error: null };
                  },
                };
              },
            };
          },
        };
      },
    };

    const result = await applyTemplateStatusUpdate(supabaseAdmin, {
      wabaId: 'waba-owner',
      templateName: 'booking_link',
      language: 'fr',
      status: 'PENDING',
      reason: null,
    });

    expect(result.updatedTenantIds).toEqual(['tenant-owner']);
    expect(rows[0].starter_template_statuses).toEqual({
      booking_link: 'APPROVED',
      'booking_link:fr': 'PENDING',
    });
  });
});
