-- STYL-431 / G6: persist ended reason and Vapi-reported cost for superadmin MTD spend.
ALTER TABLE public.vapi_call_ingest
  ADD COLUMN IF NOT EXISTS ended_reason text,
  ADD COLUMN IF NOT EXISTS cost_usd numeric;

COMMENT ON COLUMN public.vapi_call_ingest.ended_reason IS
  'Vapi endedReason from end-of-call-report; used for ops alerts and monitoring.';
COMMENT ON COLUMN public.vapi_call_ingest.cost_usd IS
  'Vapi-reported call cost in USD when present on end-of-call-report.';