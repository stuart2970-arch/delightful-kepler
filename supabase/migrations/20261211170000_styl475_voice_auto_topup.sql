-- STYL-475: Voice auto top-up monthly cap and one row per threshold crossing.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS voice_auto_topup_monthly_cap_pence INTEGER;

CREATE TABLE IF NOT EXISTS public.voice_auto_topup_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  crossing_key TEXT NOT NULL,
  billing_month TEXT NOT NULL,
  status TEXT NOT NULL,
  pack_minutes INTEGER NOT NULL,
  price_pence INTEGER NOT NULL,
  stripe_payment_intent_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT voice_auto_topup_events_status_check
    CHECK (status IN ('pending', 'granted', 'failed', 'capped')),
  CONSTRAINT voice_auto_topup_events_crossing_key_len
    CHECK (char_length(crossing_key) BETWEEN 1 AND 120)
);

CREATE UNIQUE INDEX IF NOT EXISTS voice_auto_topup_events_open_crossing_uidx
  ON public.voice_auto_topup_events (tenant_id, crossing_key)
  WHERE status IN ('pending', 'granted');

CREATE INDEX IF NOT EXISTS voice_auto_topup_events_month_idx
  ON public.voice_auto_topup_events (tenant_id, billing_month, status);

ALTER TABLE public.voice_auto_topup_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.voice_auto_topup_events FROM PUBLIC, anon;
GRANT ALL ON TABLE public.voice_auto_topup_events TO service_role;
GRANT SELECT ON TABLE public.voice_auto_topup_events TO authenticated;

CREATE POLICY voice_auto_topup_events_select_own_tenant ON public.voice_auto_topup_events
  FOR SELECT TO authenticated
  USING (
    tenant_id = (
      SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()
    )
  );

COMMENT ON TABLE public.voice_auto_topup_events IS
  'One voice auto top-up attempt per threshold crossing. A failed row does not block a later opt-in. Granted rows count towards the monthly spending cap.';