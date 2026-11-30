-- STYL-432: track Vapi call deletion after ingest. Additive, idempotent.

ALTER TABLE public.vapi_call_ingest
  ADD COLUMN IF NOT EXISTS vapi_deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS vapi_delete_error text;

COMMENT ON COLUMN public.vapi_call_ingest.vapi_deleted_at IS
  'When the call was removed from Vapi after transcript ingest completed.';
COMMENT ON COLUMN public.vapi_call_ingest.vapi_delete_error IS
  'Last Vapi delete error for sweeps; cleared on successful delete.';

CREATE INDEX IF NOT EXISTS idx_vapi_call_ingest_pending_delete
  ON public.vapi_call_ingest (created_at)
  WHERE metered_at IS NOT NULL AND vapi_deleted_at IS NULL;