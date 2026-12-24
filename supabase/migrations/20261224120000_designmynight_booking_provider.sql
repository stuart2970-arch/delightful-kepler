-- DesignMyNight (Access Collins) v4 booking provider — Wave 1 foundation.
-- Additive and idempotent. Apply on the local Supabase CLI stack for tests.
-- Do not apply to a hosted project from a developer machine.
--
-- Credentials (app_id, api_key) are stored only as app-level ciphertext
-- (TOKEN_ENC_KEY AES-256-GCM). This table is service-role only: anon and
-- authenticated have no GRANT and no RLS policy, so client-side queries
-- cannot read ciphertext or plaintext.

-- =========================================================================
-- 1. Booking mode: DesignMyNight as a first-class tenants.booking_mode
-- =========================================================================
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'tenants'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%booking_mode%'
  LOOP
    EXECUTE format('ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.tenants
  DROP CONSTRAINT IF EXISTS tenants_booking_mode_check;

ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_booking_mode_check
  CHECK (
    booking_mode IS NULL
    OR booking_mode IN (
      'walk_in_only',
      'single_calendar',
      'multi_calendar',
      'external_platform',
      'designmynight'
    )
  );

COMMENT ON CONSTRAINT tenants_booking_mode_check ON public.tenants IS
  'Includes designmynight for the Access Collins / DesignMyNight v4 booking provider.';

-- =========================================================================
-- 2. Per-tenant DesignMyNight connection (encrypted credentials at rest)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.tenant_designmynight_connections (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  venue_id text NOT NULL,
  app_id_enc text NOT NULL,
  api_key_enc text NOT NULL,
  default_booking_type text,
  enabled boolean NOT NULL DEFAULT true,
  connected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_designmynight_connections_venue_id_check CHECK (length(btrim(venue_id)) > 0),
  CONSTRAINT tenant_designmynight_connections_app_id_enc_check CHECK (length(btrim(app_id_enc)) > 0),
  CONSTRAINT tenant_designmynight_connections_api_key_enc_check CHECK (length(btrim(api_key_enc)) > 0)
);

CREATE INDEX IF NOT EXISTS tenant_designmynight_connections_enabled_idx
  ON public.tenant_designmynight_connections (enabled)
  WHERE enabled = true;

COMMENT ON TABLE public.tenant_designmynight_connections IS
  'Per-tenant DesignMyNight v4 connection. app_id_enc and api_key_enc are AES-256-GCM ciphertext. Service role only; never expose via client RLS.';

COMMENT ON COLUMN public.tenant_designmynight_connections.venue_id IS
  'DesignMyNight venue id used on /v4/venues/{id}/… calls.';

COMMENT ON COLUMN public.tenant_designmynight_connections.app_id_enc IS
  'Encrypted DesignMyNight App ID (TOKEN_ENC_KEY). Never store plaintext.';

COMMENT ON COLUMN public.tenant_designmynight_connections.api_key_enc IS
  'Encrypted DesignMyNight API key (TOKEN_ENC_KEY). Never store plaintext.';

COMMENT ON COLUMN public.tenant_designmynight_connections.default_booking_type IS
  'Optional default Collins booking type id for availability and booking-rules calls.';

COMMENT ON COLUMN public.tenant_designmynight_connections.enabled IS
  'When false the connection is stored but Wave 2 booking tools must not call DesignMyNight.';

COMMENT ON COLUMN public.tenant_designmynight_connections.connected_at IS
  'Set when credentials are saved successfully. Cleared when the row is deleted on disconnect.';

ALTER TABLE public.tenant_designmynight_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on tenant_designmynight_connections"
  ON public.tenant_designmynight_connections;
CREATE POLICY "Service role full access on tenant_designmynight_connections"
  ON public.tenant_designmynight_connections
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public.tenant_designmynight_connections FROM PUBLIC;
REVOKE ALL ON TABLE public.tenant_designmynight_connections FROM anon, authenticated;
GRANT ALL ON TABLE public.tenant_designmynight_connections TO service_role;

-- =========================================================================
-- 3. Appointment external reference for DesignMyNight booking codes (DMN-…)
-- =========================================================================
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS designmynight_reference text;

CREATE UNIQUE INDEX IF NOT EXISTS appointments_tenant_designmynight_reference_uidx
  ON public.appointments (tenant_id, designmynight_reference)
  WHERE designmynight_reference IS NOT NULL;

COMMENT ON COLUMN public.appointments.designmynight_reference IS
  'DesignMyNight booking reference returned by POST /v4/bookings (e.g. DMN-9980140810). Nullable; Wave 2 persists after a successful createBooking.';
