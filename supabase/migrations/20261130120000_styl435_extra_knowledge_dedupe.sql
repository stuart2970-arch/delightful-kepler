-- STYL-435: Deduplicate Extra Knowledge activation per Stripe subscription/item;
-- add partial unique indexes (fail safe if duplicates exist).

CREATE OR REPLACE FUNCTION public.styl435_guard_extra_knowledge_duplicates()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  dup_sub_count int;
  dup_sub_detail text;
  dup_si_count int;
  dup_si_detail text;
BEGIN
  SELECT count(*), coalesce(string_agg(detail, '; '), '')
    INTO dup_sub_count, dup_sub_detail
  FROM (
    SELECT tenant_id::text || '/' || addon_catalog_id || ' sub=' || stripe_subscription_id || ' cnt=' || count(*) AS detail
    FROM public.tenant_active_addons
    WHERE is_active IS TRUE
      AND addon_catalog_id = 'data_pack_500'
      AND stripe_subscription_id IS NOT NULL
      AND btrim(stripe_subscription_id) <> ''
    GROUP BY tenant_id, addon_catalog_id, stripe_subscription_id
    HAVING count(*) > 1
  ) s;

  IF dup_sub_count > 0 THEN
    RAISE EXCEPTION 'STYL-435: % active duplicate Extra Knowledge row group(s) by subscription: %. Dedupe before applying uniqueness.',
      dup_sub_count, dup_sub_detail;
  END IF;

  SELECT count(*), coalesce(string_agg(detail, '; '), '')
    INTO dup_si_count, dup_si_detail
  FROM (
    SELECT tenant_id::text || '/' || addon_catalog_id || ' si=' || stripe_subscription_item_id || ' cnt=' || count(*) AS detail
    FROM public.tenant_active_addons
    WHERE is_active IS TRUE
      AND addon_catalog_id = 'data_pack_500'
      AND stripe_subscription_item_id IS NOT NULL
      AND btrim(stripe_subscription_item_id) <> ''
    GROUP BY tenant_id, addon_catalog_id, stripe_subscription_item_id
    HAVING count(*) > 1
  ) s;

  IF dup_si_count > 0 THEN
    RAISE EXCEPTION 'STYL-435: % active duplicate Extra Knowledge row group(s) by subscription item: %. Dedupe before applying uniqueness.',
      dup_si_count, dup_si_detail;
  END IF;
END;
$$;

SELECT public.styl435_guard_extra_knowledge_duplicates();

CREATE UNIQUE INDEX IF NOT EXISTS tenant_active_addons_data_pack_subscription_uidx
  ON public.tenant_active_addons (tenant_id, addon_catalog_id, stripe_subscription_id)
  WHERE is_active IS TRUE
    AND addon_catalog_id = 'data_pack_500'
    AND stripe_subscription_id IS NOT NULL
    AND btrim(stripe_subscription_id) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS tenant_active_addons_data_pack_subscription_item_uidx
  ON public.tenant_active_addons (tenant_id, addon_catalog_id, stripe_subscription_item_id)
  WHERE is_active IS TRUE
    AND addon_catalog_id = 'data_pack_500'
    AND stripe_subscription_item_id IS NOT NULL
    AND btrim(stripe_subscription_item_id) <> '';

CREATE OR REPLACE FUNCTION public.activate_tenant_addon(
  p_tenant_id uuid,
  p_addon_catalog_id text,
  p_feature_id text,
  p_subscription_status text,
  p_stripe_subscription_id text,
  p_stripe_subscription_item_id text,
  p_price_paid_pence integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_repeatable boolean := (p_addon_catalog_id = 'data_pack_500');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':' || p_addon_catalog_id, 0));

  IF v_repeatable THEN
  IF p_stripe_subscription_item_id IS NOT NULL AND btrim(p_stripe_subscription_item_id) <> '' THEN
    SELECT id INTO v_id FROM tenant_active_addons
     WHERE tenant_id = p_tenant_id
       AND addon_catalog_id = p_addon_catalog_id
       AND is_active IS TRUE
       AND stripe_subscription_item_id = p_stripe_subscription_item_id
     ORDER BY created_at, id LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE tenant_active_addons SET
        subscription_status = coalesce(nullif(p_subscription_status, ''), subscription_status, 'active'),
        stripe_subscription_id = coalesce(stripe_subscription_id, p_stripe_subscription_id),
        price_paid_pence = coalesce(p_price_paid_pence, price_paid_pence),
        feature_id = coalesce(p_feature_id, feature_id),
        deactivated_at = NULL
      WHERE id = v_id;
      RETURN jsonb_build_object('id', v_id, 'outcome', 'already_active');
    END IF;
  END IF;

  IF p_stripe_subscription_id IS NOT NULL AND btrim(p_stripe_subscription_id) <> '' THEN
    SELECT id INTO v_id FROM tenant_active_addons
     WHERE tenant_id = p_tenant_id
       AND addon_catalog_id = p_addon_catalog_id
       AND is_active IS TRUE
       AND stripe_subscription_id = p_stripe_subscription_id
     ORDER BY created_at, id LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE tenant_active_addons SET
        subscription_status = coalesce(nullif(p_subscription_status, ''), subscription_status, 'active'),
        stripe_subscription_item_id = coalesce(stripe_subscription_item_id, p_stripe_subscription_item_id),
        price_paid_pence = coalesce(p_price_paid_pence, price_paid_pence),
        feature_id = coalesce(p_feature_id, feature_id),
        deactivated_at = NULL
      WHERE id = v_id;
      RETURN jsonb_build_object('id', v_id, 'outcome', 'already_active');
    END IF;
  END IF;

  INSERT INTO tenant_active_addons (tenant_id, addon_catalog_id, feature_id, quantity, is_active,
    subscription_status, activated_at, stripe_subscription_id, stripe_subscription_item_id, price_paid_pence)
  VALUES (p_tenant_id, p_addon_catalog_id, p_feature_id, 1, true,
    coalesce(nullif(p_subscription_status, ''), 'active'), now(),
    p_stripe_subscription_id, p_stripe_subscription_item_id, p_price_paid_pence)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'outcome', 'inserted');
  END IF;

  IF NOT v_repeatable THEN
    IF p_stripe_subscription_item_id IS NOT NULL AND btrim(p_stripe_subscription_item_id) <> '' THEN
      SELECT id INTO v_id FROM tenant_active_addons
       WHERE tenant_id = p_tenant_id
         AND addon_catalog_id = p_addon_catalog_id
         AND is_active IS TRUE
         AND stripe_subscription_item_id = p_stripe_subscription_item_id
       ORDER BY created_at, id LIMIT 1 FOR UPDATE;
      IF FOUND THEN
        UPDATE tenant_active_addons SET
          subscription_status = coalesce(nullif(p_subscription_status, ''), subscription_status, 'active'),
          stripe_subscription_id = coalesce(stripe_subscription_id, p_stripe_subscription_id),
          price_paid_pence = coalesce(p_price_paid_pence, price_paid_pence),
          feature_id = coalesce(p_feature_id, feature_id),
          deactivated_at = NULL
        WHERE id = v_id;
        RETURN jsonb_build_object('id', v_id, 'outcome', 'already_active');
      END IF;
    END IF;

    SELECT id INTO v_id FROM tenant_active_addons
     WHERE tenant_id = p_tenant_id AND addon_catalog_id = p_addon_catalog_id AND is_active IS TRUE
     ORDER BY created_at, id LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE tenant_active_addons SET
        subscription_status = coalesce(nullif(p_subscription_status, ''), subscription_status, 'active'),
        stripe_subscription_id = coalesce(stripe_subscription_id, p_stripe_subscription_id),
        stripe_subscription_item_id = coalesce(stripe_subscription_item_id, p_stripe_subscription_item_id),
        price_paid_pence = coalesce(p_price_paid_pence, price_paid_pence),
        feature_id = coalesce(p_feature_id, feature_id),
        deactivated_at = NULL
      WHERE id = v_id;
      RETURN jsonb_build_object('id', v_id, 'outcome', 'already_active');
    END IF;

    SELECT id INTO v_id FROM tenant_active_addons
     WHERE tenant_id = p_tenant_id AND addon_catalog_id = p_addon_catalog_id AND is_active IS NOT TRUE
     ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE tenant_active_addons SET
        is_active = true, subscription_status = coalesce(nullif(p_subscription_status, ''), 'active'),
        activated_at = now(), deactivated_at = NULL,
        stripe_subscription_id = p_stripe_subscription_id,
        stripe_subscription_item_id = p_stripe_subscription_item_id,
        price_paid_pence = p_price_paid_pence, feature_id = p_feature_id
      WHERE id = v_id;
      RETURN jsonb_build_object('id', v_id, 'outcome', 'reactivated');
    END IF;
  END IF;

  INSERT INTO tenant_active_addons (tenant_id, addon_catalog_id, feature_id, quantity, is_active,
    subscription_status, activated_at, stripe_subscription_id, stripe_subscription_item_id, price_paid_pence)
  VALUES (p_tenant_id, p_addon_catalog_id, p_feature_id, 1, true,
    coalesce(nullif(p_subscription_status, ''), 'active'), now(),
    p_stripe_subscription_id, p_stripe_subscription_item_id, p_price_paid_pence)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'outcome', 'inserted');
END;
$$;

REVOKE ALL ON FUNCTION public.activate_tenant_addon(uuid, text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_tenant_addon(uuid, text, text, text, text, text, integer) TO service_role;