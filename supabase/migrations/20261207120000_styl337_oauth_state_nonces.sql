-- STYL-337: single-use OAuth state nonces (Calendar and other signed state flows).
-- Local CLI / staging release only. Do not apply from a developer machine to hosted prod.

CREATE TABLE IF NOT EXISTS public.oauth_state_nonces (
  nonce text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_state_nonces_expires_at_idx
  ON public.oauth_state_nonces (expires_at);

ALTER TABLE public.oauth_state_nonces ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on oauth_state_nonces" ON public.oauth_state_nonces;
CREATE POLICY "Service role full access on oauth_state_nonces"
  ON public.oauth_state_nonces
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public.oauth_state_nonces FROM PUBLIC;
REVOKE ALL ON TABLE public.oauth_state_nonces FROM anon, authenticated;
GRANT ALL ON TABLE public.oauth_state_nonces TO service_role;

COMMENT ON TABLE public.oauth_state_nonces IS
  'STYL-337: one row per consumed OAuth state nonce. Expired rows should be purged periodically (e.g. hourly job).';

CREATE OR REPLACE FUNCTION public.purge_expired_oauth_state_nonces()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.oauth_state_nonces WHERE expires_at < now();
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_oauth_state_nonces() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_expired_oauth_state_nonces() FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_oauth_state_nonces() TO service_role;