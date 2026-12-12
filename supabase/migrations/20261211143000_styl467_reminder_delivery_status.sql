-- STYL-467: Twilio delivery statuses for appointment reminders.
-- Apply on staging via the normal migration pipeline only. Do not db push to hosted prod.

ALTER TABLE public.appointment_reminders
  DROP CONSTRAINT IF EXISTS appointment_reminders_delivery_status_check;

ALTER TABLE public.appointment_reminders
  ADD CONSTRAINT appointment_reminders_delivery_status_check
  CHECK (
    twilio_delivery_status IS NULL
    OR twilio_delivery_status IN ('queued', 'sent', 'delivered', 'undelivered', 'failed')
  );

CREATE INDEX IF NOT EXISTS appointment_reminders_twilio_message_sid_idx
  ON public.appointment_reminders (twilio_message_sid)
  WHERE twilio_message_sid IS NOT NULL;

COMMENT ON COLUMN public.appointment_reminders.twilio_delivery_status IS
  'Twilio message status: queued, sent, delivered, undelivered, or failed. Null until the send is accepted.';
