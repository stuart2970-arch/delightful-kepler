-- STYL-349: append-only superadmin / platform admin audit log.
-- Retain rows for 12 months; schedule monthly purge (see comment). Local CLI / staging release only.

CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid NOT NULL,
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
  claimed_tenant_id uuid,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS admin_audit_log_tenant_created_idx
  ON public.admin_audit_log (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS admin_audit_log_actor_created_idx
  ON public.admin_audit_log (actor_user_id, created_at DESC);

ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role insert on admin_audit_log" ON public.admin_audit_log;
CREATE POLICY "Service role insert on admin_audit_log"
  ON public.admin_audit_log
  FOR INSERT
  TO service_role
  WITH CHECK (true);

DROP POLICY IF EXISTS "Superadmin select on admin_audit_log" ON public.admin_audit_log;
CREATE POLICY "Superadmin select on admin_audit_log"
  ON public.admin_audit_log
  FOR SELECT
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE profiles.id = auth.uid() AND profiles.is_super_admin = true
  ));

REVOKE ALL ON TABLE public.admin_audit_log FROM PUBLIC;
REVOKE ALL ON TABLE public.admin_audit_log FROM anon, authenticated;
GRANT SELECT ON TABLE public.admin_audit_log TO authenticated;
GRANT INSERT, DELETE ON TABLE public.admin_audit_log TO service_role;

COMMENT ON TABLE public.admin_audit_log IS
  'STYL-349: append-only log of superadmin access (GDPR, impersonation, billing overrides, tenant-scoped reads). Retain 12 months then purge via purge_admin_audit_log_older_than().';

CREATE OR REPLACE FUNCTION public.purge_admin_audit_log_older_than(cutoff timestamptz DEFAULT (now() - interval '12 months'))
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.admin_audit_log WHERE created_at < cutoff;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_admin_audit_log_older_than(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_admin_audit_log_older_than(timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_admin_audit_log_older_than(timestamptz) TO service_role;