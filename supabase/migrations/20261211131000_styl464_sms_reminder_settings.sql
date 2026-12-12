-- STYL-464: SMS booking reminder settings (tenant) and per-appointment reminder rows.
-- Apply on staging via the normal migration pipeline only. Do not db push from a dev machine to hosted prod.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS sms_reminders_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS sms_reminder_timing text NOT NULL DEFAULT '24h'
    CHECK (sms_reminder_timing IN ('24h', 'morning_of'));

COMMENT ON COLUMN public.tenants.sms_reminders_enabled IS
  'When true and the tenant has a StyleFlo mobile number, appointment SMS reminders may be sent.';
COMMENT ON COLUMN public.tenants.sms_reminder_timing IS
  '24h = twenty-four hours before start; morning_of = 08:00 UK on the day, or 20:00 the evening before if start is before 09:30.';

CREATE TABLE IF NOT EXISTS public.appointment_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL REFERENCES public.appointments (id) ON DELETE CASCADE,
  appointment_start_at_schedule timestamptz NOT NULL,
  scheduled_for timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  skip_reason text,
  sent_at timestamptz,
  twilio_message_sid text,
  segments smallint,
  twilio_delivery_status text,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_reminders_appointment_start_unique
    UNIQUE (appointment_id, appointment_start_at_schedule)
);

CREATE INDEX IF NOT EXISTS appointment_reminders_tenant_scheduled_idx
  ON public.appointment_reminders (tenant_id, scheduled_for)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS appointment_reminders_appointment_idx
  ON public.appointment_reminders (appointment_id);

ALTER TABLE public.appointment_reminders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS select_appointment_reminders ON public.appointment_reminders;
CREATE POLICY select_appointment_reminders
  ON public.appointment_reminders
  FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_auth_tenant_id());

DROP POLICY IF EXISTS "Service role full access on appointment_reminders" ON public.appointment_reminders;
CREATE POLICY "Service role full access on appointment_reminders"
  ON public.appointment_reminders
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public.appointment_reminders FROM PUBLIC;
GRANT SELECT ON TABLE public.appointment_reminders TO authenticated;
GRANT ALL ON TABLE public.appointment_reminders TO service_role;

COMMENT ON TABLE public.appointment_reminders IS
  'STYL-464: one row per appointment start time scheduled for an SMS reminder. Idempotent on appointment_id + appointment_start_at_schedule.';