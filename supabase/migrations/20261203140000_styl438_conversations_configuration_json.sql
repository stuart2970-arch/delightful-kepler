-- STYL-438: persist lead-email dedup and dashboard booking flags on conversations
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS configuration_json jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS conversations_lead_email_sent_idx
  ON public.conversations ((configuration_json->>'last_lead_email_kind'))
  WHERE (configuration_json->>'last_lead_email_kind') IS NOT NULL;