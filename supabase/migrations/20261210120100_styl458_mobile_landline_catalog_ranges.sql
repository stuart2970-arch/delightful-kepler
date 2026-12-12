-- STYL-458: Align sliding bolt-on catalogue with marketing/sign-up tier contract.
-- Mobile: 100–500 texts at £10.99–£14.99/mo. Landline: up to £18.99/mo (1899 pence).

UPDATE public.addon_catalog
SET included_sms = 100,
    max_sms = 500
WHERE id = 'mobile_addon';

UPDATE public.addon_catalog
SET max_price_pence = 1899
WHERE id = 'landline_addon';