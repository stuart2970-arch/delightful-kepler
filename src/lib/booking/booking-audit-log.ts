import type { SupabaseClient } from '@supabase/supabase-js'

export type ManageBookingAuditSource = 'manage_link'

export type ManageBookingAuditOutcome = 'accepted' | 'rejected'

export type WriteManageBookingAuditInput = {
  tenantId: string
  outcome: ManageBookingAuditOutcome
  reason: string
  httpStatus: number
  staffId?: string | null
  serviceId?: string | null
  slotStart?: string | null
  slotEnd?: string | null
  customerEmail?: string | null
}

export async function writeManageBookingAudit(
  admin: SupabaseClient,
  entry: WriteManageBookingAuditInput,
): Promise<void> {
  const { error } = await admin.from('booking_audit_log').insert({
    tenant_id: entry.tenantId,
    chatbot_id: null,
    source: 'manage_link' satisfies ManageBookingAuditSource,
    outcome: entry.outcome,
    reason: entry.reason,
    http_status: entry.httpStatus,
    ip_address: null,
    staff_id: entry.staffId ?? null,
    service_id: entry.serviceId ?? null,
    slot_start: entry.slotStart ?? null,
    slot_end: entry.slotEnd ?? null,
    customer_email: entry.customerEmail ?? null,
    ignored_body_tenant: false,
  })
  if (error) {
    console.error('[ManageBooking] Audit insert failed:', error.message)
  }
}