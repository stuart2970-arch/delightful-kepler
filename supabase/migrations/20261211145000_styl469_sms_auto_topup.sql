-- STYL-469: SMS auto top-up preferences and one row per threshold crossing.
-- Prices are not stored here. The charge uses the catalogue tier for the chosen text count.
-- Monthly cap: the tenant picks 1, 2, or 3 packs. The hard ceiling is three times the
-- catalogue's highest pack price, so a bug cannot buy an unbounded number of packs.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS sms_auto_topup BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sms_auto_topup_threshold INTEGER,
  ADD COLUMN IF NOT EXISTS sms_auto_topup_pack_sms INTEGER,
  ADD COLUMN IF NOT EXISTS sms_auto_topup_monthly_cap_pence INTEGER;

CREATE TABLE IF NOT EXISTS public.sms_auto_topup_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  crossing_key TEXT NOT NULL,
  billing_month TEXT NOT NULL,
  status TEXT NOT NULL,
  pack_sms INTEGER NOT NULL,
  price_pence INTEGER NOT NULL,
  stripe_payment_intent_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT sms_auto_topup_events_status_check
    CHECK (status IN ('pending', 'granted', 'failed', 'capped')),
  CONSTRAINT sms_auto_topup_events_crossing_key_len
    CHECK (char_length(crossing_key) BETWEEN 1 AND 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS sms_auto_topup_events_open_crossing_uidx
  ON public.sms_auto_topup_events (tenant_id, crossing_key)
  WHERE status IN ('pending', 'granted');

CREATE INDEX IF NOT EXISTS sms_auto_topup_events_month_idx
  ON public.sms_auto_topup_events (tenant_id, billing_month, status);

ALTER TABLE public.sms_auto_topup_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sms_auto_topup_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.sms_auto_topup_events TO service_role;

COMMENT ON TABLE public.sms_auto_topup_events IS
  'One SMS auto top-up attempt per threshold crossing. A failed row does not block a later opt-in. Granted rows count towards the monthly spending cap.';
