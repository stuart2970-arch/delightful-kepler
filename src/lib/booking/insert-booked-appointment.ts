import type { SupabaseClient } from '@supabase/supabase-js';
import { APPOINTMENT_STATUS_BOOKED } from '@/lib/booking/appointment-status';

export type BookedAppointmentInsert = {
  tenant_id: string;
  staff_id: string;
  service_id: string | null;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  start_time: string;
  end_time: string;
  google_event_id?: string | null;
  microsoft_event_id?: string | null;
};

export async function insertBookedAppointmentIfFree(
  admin: SupabaseClient,
  row: BookedAppointmentInsert,
): Promise<{ ok: true; appointmentId: string } | { ok: false; reason: 'overlap' | 'error' }> {
  const { data, error } = await admin.rpc('insert_booked_appointment_if_free', {
    p_tenant_id: row.tenant_id,
    p_staff_id: row.staff_id,
    p_service_id: row.service_id,
    p_customer_name: row.customer_name,
    p_customer_email: row.customer_email,
    p_customer_phone: row.customer_phone,
    p_start_time: row.start_time,
    p_end_time: row.end_time,
    p_google_event_id: row.google_event_id ?? null,
    p_microsoft_event_id: row.microsoft_event_id ?? null,
  });

  if (error) {
    console.error('[Appointments] Atomic insert RPC failed:', error.message);
    return { ok: false, reason: 'error' };
  }
  if (!data) {
    return { ok: false, reason: 'overlap' };
  }
  return { ok: true, appointmentId: String(data) };
}

/** Legacy direct insert used only when RPC is unavailable in older DBs. */
export async function insertBookedAppointmentFallback(
  admin: SupabaseClient,
  row: BookedAppointmentInsert,
): Promise<{ ok: true; appointmentId: string } | { ok: false; reason: 'error' }> {
  const { data, error } = await admin
    .from('appointments')
    .insert({ ...row, status: APPOINTMENT_STATUS_BOOKED, customer_email: row.customer_email.trim().toLowerCase() })
    .select('id')
    .single();
  if (error || !data?.id) {
    return { ok: false, reason: 'error' };
  }
  return { ok: true, appointmentId: data.id as string };
}