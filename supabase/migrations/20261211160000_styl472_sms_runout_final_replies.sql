-- STYL-472: one final "please call us" SMS per customer per text run-out period.

CREATE TABLE public.sms_runout_final_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  customer_phone_e164 text NOT NULL,
  runout_key text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_runout_final_replies_period_key UNIQUE (tenant_id, customer_phone_e164, runout_key)
);

CREATE INDEX sms_runout_final_replies_tenant_sent_idx
  ON public.sms_runout_final_replies (tenant_id, sent_at DESC);

ALTER TABLE public.sms_runout_final_replies ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sms_runout_final_replies FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.sms_runout_final_replies TO authenticated;
GRANT ALL ON TABLE public.sms_runout_final_replies TO service_role;

DROP POLICY IF EXISTS select_own_sms_runout_final_replies ON public.sms_runout_final_replies;
CREATE POLICY select_own_sms_runout_final_replies ON public.sms_runout_final_replies
  FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_auth_tenant_id());