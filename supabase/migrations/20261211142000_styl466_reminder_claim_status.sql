-- STYL-466: claimed status so the reminder sweep can take a row atomically.
-- Apply on staging via the normal migration pipeline only. Do not db push to hosted prod.

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT con.conname INTO constraint_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'appointment_reminders'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%status%'
    AND pg_get_constraintdef(con.oid) NOT ILIKE '%twilio_delivery_status%'
  LIMIT 1;

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.appointment_reminders DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE public.appointment_reminders
  ADD CONSTRAINT appointment_reminders_status_check
  CHECK (status IN ('pending', 'claimed', 'sent', 'skipped', 'failed'));

COMMENT ON COLUMN public.appointment_reminders.status IS
  'pending = waiting; claimed = a sweep has taken the row; sent = accepted by Twilio; skipped = not sent (see skip_reason); failed = Twilio rejected the send.';
