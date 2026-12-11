-- STYL-468: SMS pack prices stay £5.99–£14.99 in £1 steps.
-- The text ceiling is 550 so each £1 step is 50 texts
-- (100 texts at £5.99 through 550 texts at £14.99), valid 3 months.
-- The earlier sliding-scale seed stored a 300-text ceiling, which is not that step.

UPDATE public.addon_catalog
SET max_sms = 550
WHERE id = 'sms_pack_100'
  AND monthly_price_pence = 599
  AND max_price_pence = 1499
  AND price_step_pence = 100
  AND included_sms = 100;
