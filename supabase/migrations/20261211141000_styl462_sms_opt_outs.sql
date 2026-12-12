-- STYL-462: per-business SMS opt-outs.
-- One active row per tenant and customer phone. The business number is the
-- StyleFlo number the customer texted, so a lookup can use either the tenant
-- or that number. Service role writes. Tenant members may read their own rows.

CREATE TABLE public.sms_opt_outs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  business_phone_e164 text NOT NULL,
  customer_phone_e164 text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('stop', 'twilio_21610', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  CONSTRAINT sms_opt_outs_tenant_customer_key UNIQUE (tenant_id, customer_phone_e164)
);

CREATE INDEX sms_opt_outs_business_customer_active_idx
  ON public.sms_opt_outs (business_phone_e164, customer_phone_e164)
  WHERE lifted_at IS NULL;

ALTER TABLE public.sms_opt_outs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sms_opt_outs FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.sms_opt_outs TO authenticated;
GRANT ALL ON TABLE public.sms_opt_outs TO service_role;

DROP POLICY IF EXISTS select_own_sms_opt_outs ON public.sms_opt_outs;
CREATE POLICY select_own_sms_opt_outs ON public.sms_opt_outs
  FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_auth_tenant_id());
