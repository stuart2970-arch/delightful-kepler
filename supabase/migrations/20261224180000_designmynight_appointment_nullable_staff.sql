-- DesignMyNight Wave 2: table bookings are venue-level, not staff/service slots.
-- Additive. Safe on staging (drops NOT NULL) and on production (no-op when already
-- nullable). No CHECK that would reject production blockout rows with null service_id.
-- Do not apply to a hosted project from a developer machine.

ALTER TABLE public.appointments
  ALTER COLUMN staff_id DROP NOT NULL;

ALTER TABLE public.appointments
  ALTER COLUMN service_id DROP NOT NULL;

COMMENT ON COLUMN public.appointments.staff_id IS
  'Nullable for DesignMyNight table bookings (no salon staff). Calendar bookings still write a staff id.';

COMMENT ON COLUMN public.appointments.service_id IS
  'Nullable for DesignMyNight table bookings. Calendar bookings still write a service id.';
