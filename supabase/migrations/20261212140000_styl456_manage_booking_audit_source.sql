-- STYL-456: allow booking_audit_log rows for customer manage-link cancel/reschedule.

ALTER TABLE public.booking_audit_log
  DROP CONSTRAINT IF EXISTS booking_audit_log_source_check;

ALTER TABLE public.booking_audit_log
  ADD CONSTRAINT booking_audit_log_source_check
  CHECK (source IN ('vapi', 'widget', 'anonymous', 'manage_link'));

COMMENT ON TABLE public.booking_audit_log IS
  'Audit for /api/v3/CreateBooking attempts and public manage-link booking changes (STYL-266, STYL-456).';