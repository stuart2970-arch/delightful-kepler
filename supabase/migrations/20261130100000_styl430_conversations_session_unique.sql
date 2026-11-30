-- STYL-430: one conversation row per tenant + voice/web session; model memory for availability.
ALTER TABLE public.conversations
ADD COLUMN IF NOT EXISTS voice_model_context text;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY tenant_id, user_session_id
      ORDER BY created_at DESC, id DESC
    ) AS rn
  FROM public.conversations
)
DELETE FROM public.conversations c
USING ranked r
WHERE c.id = r.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS conversations_tenant_session_uidx
  ON public.conversations (tenant_id, user_session_id);