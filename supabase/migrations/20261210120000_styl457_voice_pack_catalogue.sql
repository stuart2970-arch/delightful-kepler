-- STYL-457: Align local/staging voice pack sliding scale with production (£14.99–£39.99, 30–130 minutes, £1 steps).
-- Add-only, idempotent.

UPDATE public.addon_catalog
SET
  monthly_price_pence = 1499,
  max_price_pence = 3999,
  included_voice_minutes = 30,
  max_voice_minutes = 130,
  price_step_pence = 100,
  is_sliding = true,
  is_active = true
WHERE id = 'voice_pack_20'
  AND category = 'voice_pack';