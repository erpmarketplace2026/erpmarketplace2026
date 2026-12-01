-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY / BLING / ML DEVCENTER)
-- Migration: 20261201110000_ml_catalog_exact_parity.sql
-- Módulo: Anúncios & Catálogo — Paridade Exata 1:1 com Central de Vendedores ML
-- Descrição:
--   1. Adiciona colunas de paridade em `ml_sale_options` (`units_7d`, `units_30d`,
--      `missing_video`, `experience_status`, `experience_color`, `experience_score`,
--      `recommendation_button`) de forma 100% aditiva e não-destrutiva.
--   2. Amplia `status` permitido em `ml_families` e `ml_sale_options` para cobrir
--      `inactive`, `not_yet_active` e `payment_required` além de `active`, `paused`,
--      `under_review` e `closed`.
--   3. Atualiza `sync_ml_catalog_hierarchy` adicionando `p_cleanup_obsolete` (default true)
--      para suportar sincronização progressiva em lotes sem estourar timeout na Vercel.
--   4. Garante `GRANT` explícito para `authenticated` e `service_role`.
-- ==============================================================================

-- 1. Colunas aditivas de paridade 1:1 em `ml_sale_options`
ALTER TABLE public.ml_sale_options
    ADD COLUMN IF NOT EXISTS units_7d INTEGER NOT NULL DEFAULT 0 CHECK (units_7d >= 0),
    ADD COLUMN IF NOT EXISTS units_30d INTEGER NOT NULL DEFAULT 0 CHECK (units_30d >= 0),
    ADD COLUMN IF NOT EXISTS missing_video BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS experience_status TEXT,
    ADD COLUMN IF NOT EXISTS experience_color TEXT,
    ADD COLUMN IF NOT EXISTS experience_score INTEGER
        CHECK (experience_score IS NULL OR (experience_score >= 0 AND experience_score <= 100)),
    ADD COLUMN IF NOT EXISTS recommendation_button TEXT;

-- 2. Atualização segura das constraints de `status` em `ml_families` e `ml_sale_options`
DO $$
DECLARE
    c RECORD;
BEGIN
    FOR c IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.ml_families'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE public.ml_families DROP CONSTRAINT IF EXISTS %I;', c.conname);
    END LOOP;

    FOR c IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.ml_sale_options'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE public.ml_sale_options DROP CONSTRAINT IF EXISTS %I;', c.conname);
    END LOOP;
END $$;

ALTER TABLE public.ml_families
    ADD CONSTRAINT ml_families_status_check
    CHECK (status IN ('active', 'paused', 'under_review', 'inactive', 'closed'));

ALTER TABLE public.ml_sale_options
    ADD CONSTRAINT ml_sale_options_status_check
    CHECK (status IN ('active', 'paused', 'under_review', 'inactive', 'not_yet_active', 'payment_required', 'closed'));

-- 3. Remove assinatura antiga de 6 parâmetros antes de recriar com default no 7º parâmetro (evita PGRST203)
DROP FUNCTION IF EXISTS public.sync_ml_catalog_hierarchy(UUID, UUID, TEXT, JSONB, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.sync_ml_catalog_hierarchy(UUID, UUID, TEXT, JSONB, JSONB, JSONB, BOOLEAN);

CREATE OR REPLACE FUNCTION public.sync_ml_catalog_hierarchy(
    p_organization_id UUID,
    p_user_id UUID,
    p_seller_id TEXT,
    p_families JSONB,
    p_variations JSONB,
    p_sale_options JSONB,
    p_cleanup_obsolete BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := timezone('utc'::text, now());
    v_families_upserted INTEGER := 0;
    v_variations_upserted INTEGER := 0;
    v_options_upserted INTEGER := 0;
    v_options_closed INTEGER := 0;
    v_families_closed INTEGER := 0;
BEGIN
    -- 1. Upsert Nível 1: ml_families
    INSERT INTO public.ml_families (
        family_id,
        organization_id,
        user_id,
        seller_id,
        is_official_family_id,
        title,
        thumbnail_url,
        status,
        last_synced_at
    )
    SELECT
        x.family_id,
        p_organization_id,
        p_user_id,
        p_seller_id,
        COALESCE(x.is_official_family_id, true),
        x.title,
        x.thumbnail_url,
        CASE
            WHEN x.status IN ('active', 'paused', 'under_review', 'inactive', 'closed') THEN x.status
            ELSE 'active'
        END,
        v_now
    FROM jsonb_to_recordset(COALESCE(p_families, '[]'::jsonb)) AS x(
        family_id TEXT,
        is_official_family_id BOOLEAN,
        title TEXT,
        thumbnail_url TEXT,
        status TEXT
    )
    ON CONFLICT (family_id) DO UPDATE SET
        organization_id = EXCLUDED.organization_id,
        user_id = EXCLUDED.user_id,
        seller_id = EXCLUDED.seller_id,
        is_official_family_id = EXCLUDED.is_official_family_id,
        title = EXCLUDED.title,
        thumbnail_url = EXCLUDED.thumbnail_url,
        status = EXCLUDED.status,
        last_synced_at = v_now,
        updated_at = v_now;

    GET DIAGNOSTICS v_families_upserted = ROW_COUNT;

    -- 2. Upsert Nível 2: ml_variations
    INSERT INTO public.ml_variations (
        user_product_id,
        family_id,
        organization_id,
        user_id,
        seller_id,
        variation_name,
        sku,
        thumbnail_url,
        available_quantity,
        mlbs_list,
        last_synced_at
    )
    SELECT
        x.user_product_id,
        x.family_id,
        p_organization_id,
        p_user_id,
        p_seller_id,
        x.variation_name,
        x.sku,
        x.thumbnail_url,
        GREATEST(0, COALESCE(x.available_quantity, 0)),
        COALESCE(x.mlbs_list, '[]'::jsonb),
        v_now
    FROM jsonb_to_recordset(COALESCE(p_variations, '[]'::jsonb)) AS x(
        user_product_id TEXT,
        family_id TEXT,
        variation_name TEXT,
        sku TEXT,
        thumbnail_url TEXT,
        available_quantity INTEGER,
        mlbs_list JSONB
    )
    ON CONFLICT (user_product_id) DO UPDATE SET
        family_id = EXCLUDED.family_id,
        organization_id = EXCLUDED.organization_id,
        user_id = EXCLUDED.user_id,
        seller_id = EXCLUDED.seller_id,
        variation_name = EXCLUDED.variation_name,
        sku = EXCLUDED.sku,
        thumbnail_url = EXCLUDED.thumbnail_url,
        available_quantity = EXCLUDED.available_quantity,
        mlbs_list = EXCLUDED.mlbs_list,
        last_synced_at = v_now,
        updated_at = v_now;

    GET DIAGNOSTICS v_variations_upserted = ROW_COUNT;

    -- 3. Upsert Nível 3: ml_sale_options
    INSERT INTO public.ml_sale_options (
        item_id,
        user_product_id,
        family_id,
        organization_id,
        user_id,
        seller_id,
        title,
        category_id,
        listing_type_id,
        catalog_listing,
        catalog_product_id,
        has_wholesale,
        base_price,
        promo_price,
        sale_fee_amount,
        sale_fee_pct,
        shipping_cost_amount,
        free_shipping,
        shipping_mode_label,
        shipping_logistic_type,
        net_receive_amount,
        visits_7d,
        sales_7d,
        sales_30d,
        units_7d,
        units_30d,
        sold_quantity,
        conversion_rate_7d,
        health_score,
        pending_goals_count,
        recommendation_title,
        recommendation_action,
        recommendation_button,
        missing_video,
        experience_status,
        experience_color,
        experience_score,
        status,
        sub_status,
        permalink,
        thumbnail_url,
        last_synced_at
    )
    SELECT
        x.item_id,
        x.user_product_id,
        x.family_id,
        p_organization_id,
        p_user_id,
        p_seller_id,
        x.title,
        x.category_id,
        COALESCE(x.listing_type_id, 'gold_special'),
        COALESCE(x.catalog_listing, false),
        x.catalog_product_id,
        COALESCE(x.has_wholesale, false),
        GREATEST(0, COALESCE(x.base_price, 0)),
        CASE WHEN x.promo_price IS NOT NULL AND x.promo_price >= 0 THEN x.promo_price ELSE NULL END,
        GREATEST(0, COALESCE(x.sale_fee_amount, 0)),
        GREATEST(0, COALESCE(x.sale_fee_pct, 0)),
        GREATEST(0, COALESCE(x.shipping_cost_amount, 0)),
        COALESCE(x.free_shipping, false),
        COALESCE(x.shipping_mode_label, 'Envio por conta do comprador'),
        COALESCE(x.shipping_logistic_type, 'padrao'),
        COALESCE(x.net_receive_amount, 0),
        GREATEST(0, COALESCE(x.visits_7d, 0)),
        GREATEST(0, COALESCE(x.sales_7d, 0)),
        GREATEST(0, COALESCE(x.sales_30d, 0)),
        GREATEST(0, COALESCE(x.units_7d, x.sales_7d, 0)),
        GREATEST(0, COALESCE(x.units_30d, x.sales_30d, 0)),
        GREATEST(0, COALESCE(x.sold_quantity, 0)),
        GREATEST(0, COALESCE(x.conversion_rate_7d, 0)),
        CASE
            WHEN x.health_score IS NOT NULL AND x.health_score >= 0 AND x.health_score <= 100
            THEN x.health_score
            ELSE NULL
        END,
        GREATEST(0, COALESCE(x.pending_goals_count, 0)),
        x.recommendation_title,
        x.recommendation_action,
        x.recommendation_button,
        COALESCE(x.missing_video, false),
        x.experience_status,
        x.experience_color,
        CASE
            WHEN x.experience_score IS NOT NULL AND x.experience_score >= 0 AND x.experience_score <= 100
            THEN x.experience_score
            ELSE NULL
        END,
        CASE
            WHEN x.status IN ('active', 'paused', 'under_review', 'inactive', 'not_yet_active', 'payment_required', 'closed')
            THEN x.status
            ELSE 'paused'
        END,
        x.sub_status,
        x.permalink,
        x.thumbnail_url,
        v_now
    FROM jsonb_to_recordset(COALESCE(p_sale_options, '[]'::jsonb)) AS x(
        item_id TEXT,
        user_product_id TEXT,
        family_id TEXT,
        title TEXT,
        category_id TEXT,
        listing_type_id TEXT,
        catalog_listing BOOLEAN,
        catalog_product_id TEXT,
        has_wholesale BOOLEAN,
        base_price NUMERIC,
        promo_price NUMERIC,
        sale_fee_amount NUMERIC,
        sale_fee_pct NUMERIC,
        shipping_cost_amount NUMERIC,
        free_shipping BOOLEAN,
        shipping_mode_label TEXT,
        shipping_logistic_type TEXT,
        net_receive_amount NUMERIC,
        visits_7d INTEGER,
        sales_7d INTEGER,
        sales_30d INTEGER,
        units_7d INTEGER,
        units_30d INTEGER,
        sold_quantity INTEGER,
        conversion_rate_7d NUMERIC,
        health_score INTEGER,
        pending_goals_count INTEGER,
        recommendation_title TEXT,
        recommendation_action TEXT,
        recommendation_button TEXT,
        missing_video BOOLEAN,
        experience_status TEXT,
        experience_color TEXT,
        experience_score INTEGER,
        status TEXT,
        sub_status TEXT,
        permalink TEXT,
        thumbnail_url TEXT
    )
    ON CONFLICT (item_id) DO UPDATE SET
        user_product_id = EXCLUDED.user_product_id,
        family_id = EXCLUDED.family_id,
        organization_id = EXCLUDED.organization_id,
        user_id = EXCLUDED.user_id,
        seller_id = EXCLUDED.seller_id,
        title = EXCLUDED.title,
        category_id = EXCLUDED.category_id,
        listing_type_id = EXCLUDED.listing_type_id,
        catalog_listing = EXCLUDED.catalog_listing,
        catalog_product_id = EXCLUDED.catalog_product_id,
        has_wholesale = EXCLUDED.has_wholesale,
        base_price = EXCLUDED.base_price,
        promo_price = EXCLUDED.promo_price,
        sale_fee_amount = EXCLUDED.sale_fee_amount,
        sale_fee_pct = EXCLUDED.sale_fee_pct,
        shipping_cost_amount = EXCLUDED.shipping_cost_amount,
        free_shipping = EXCLUDED.free_shipping,
        shipping_mode_label = EXCLUDED.shipping_mode_label,
        shipping_logistic_type = EXCLUDED.shipping_logistic_type,
        net_receive_amount = EXCLUDED.net_receive_amount,
        visits_7d = EXCLUDED.visits_7d,
        sales_7d = EXCLUDED.sales_7d,
        sales_30d = EXCLUDED.sales_30d,
        units_7d = EXCLUDED.units_7d,
        units_30d = EXCLUDED.units_30d,
        sold_quantity = EXCLUDED.sold_quantity,
        conversion_rate_7d = EXCLUDED.conversion_rate_7d,
        health_score = EXCLUDED.health_score,
        pending_goals_count = EXCLUDED.pending_goals_count,
        recommendation_title = EXCLUDED.recommendation_title,
        recommendation_action = EXCLUDED.recommendation_action,
        recommendation_button = EXCLUDED.recommendation_button,
        missing_video = EXCLUDED.missing_video,
        experience_status = EXCLUDED.experience_status,
        experience_color = EXCLUDED.experience_color,
        experience_score = EXCLUDED.experience_score,
        status = EXCLUDED.status,
        sub_status = EXCLUDED.sub_status,
        permalink = EXCLUDED.permalink,
        thumbnail_url = EXCLUDED.thumbnail_url,
        last_synced_at = v_now,
        updated_at = v_now;

    GET DIAGNOSTICS v_options_upserted = ROW_COUNT;

    -- 4. Limpeza opcional de obsoletos (executada apenas em sync completo único, não em lotes parciais)
    IF p_cleanup_obsolete THEN
        UPDATE public.ml_sale_options
        SET status = 'closed', updated_at = v_now
        WHERE seller_id = p_seller_id
          AND (
              (p_organization_id IS NOT NULL AND organization_id = p_organization_id)
              OR (p_organization_id IS NULL AND organization_id IS NULL AND user_id = p_user_id)
          )
          AND status <> 'closed'
          AND last_synced_at < v_now;

        GET DIAGNOSTICS v_options_closed = ROW_COUNT;

        DELETE FROM public.ml_variations v
        WHERE v.seller_id = p_seller_id
          AND (
              (p_organization_id IS NOT NULL AND v.organization_id = p_organization_id)
              OR (p_organization_id IS NULL AND v.organization_id IS NULL AND v.user_id = p_user_id)
          )
          AND v.last_synced_at < v_now
          AND NOT EXISTS (
              SELECT 1
              FROM public.ml_sale_options o
              WHERE o.user_product_id = v.user_product_id
                AND o.status <> 'closed'
          );

        UPDATE public.ml_families f
        SET status = 'closed', updated_at = v_now
        WHERE f.seller_id = p_seller_id
          AND (
              (p_organization_id IS NOT NULL AND f.organization_id = p_organization_id)
              OR (p_organization_id IS NULL AND f.organization_id IS NULL AND f.user_id = p_user_id)
          )
          AND f.status <> 'closed'
          AND f.last_synced_at < v_now;

        GET DIAGNOSTICS v_families_closed = ROW_COUNT;
    END IF;

    RETURN jsonb_build_object(
        'families_upserted', v_families_upserted,
        'variations_upserted', v_variations_upserted,
        'options_upserted', v_options_upserted,
        'options_closed', v_options_closed,
        'families_closed', v_families_closed,
        'synced_at', v_now
    );
END;
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ml_families TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ml_variations TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ml_sale_options TO authenticated, service_role;
GRANT SELECT ON public.ml_families_aggregated TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_ml_catalog_hierarchy(UUID, UUID, TEXT, JSONB, JSONB, JSONB, BOOLEAN) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
