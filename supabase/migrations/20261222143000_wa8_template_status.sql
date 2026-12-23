-- WA-8: persist Meta WhatsApp template review statuses per connected account.
-- Webhook message_template_status_update writes this JSON map; the dashboard reads it.

ALTER TABLE public.whatsapp_accounts
  ADD COLUMN IF NOT EXISTS starter_template_statuses JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.whatsapp_accounts.starter_template_statuses IS
  'Map of WhatsApp template name to the latest Meta status (APPROVED, REJECTED, PAUSED, PENDING, and related review states).';
