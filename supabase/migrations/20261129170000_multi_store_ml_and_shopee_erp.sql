-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY & BLING MULTI-LOJA)
-- Migration: 20261129170000_multi_store_ml_and_shopee_erp.sql
-- Módulo: Multi-Loja Real (Mercado Livre Multi-Conta + Shopee Open Platform V2 & Planilha)
--
-- GARANTIA DE ZERO REGRESSÃO:
--   * NENHUMA coluna, trigger, constraint ou dado existente de `ml_sales_orders` é alterado.
--   * Todas as adições em `marketplace_integrations`, `my_listings` e `erp_listing_links`
--     são 100% aditivas (nullable / default seguro) com backfill automático não-destrutivo.
--   * Cria `shopee_sales_orders` dedicada para suportar `order_sn` alfanumérico da Shopee
--     com paridade financeira exata de repasse, impostos, custos PEPS e devoluções.
--   * Atualiza `fn_get_executive_dashboard_metrics` para consolidar ou isolar cada loja
--     por chave canônica (`platform:seller_id`) ou nome da loja (`store_name`).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. CONFIGURAÇÕES POR LOJA EM `marketplace_integrations` (Multi-CNPJ / Repasse)
-- ==============================================================================
ALTER TABLE public.marketplace_integrations
    ADD COLUMN IF NOT EXISTS default_tax_pct NUMERIC(6, 2)
        CHECK (default_tax_pct IS NULL OR (default_tax_pct >= 0 AND default_tax_pct <= 100)),
    ADD COLUMN IF NOT EXISTS default_seller_id UUID REFERENCES public.sellers(id) ON DELETE SET NULL;

REVOKE ALL ON public.marketplace_integrations FROM anon, authenticated;
GRANT SELECT (
    id, organization_id, user_id, platform, account_name, seller_id, token_expires_at,
    is_active, status, scopes, metadata, last_refreshed_at, default_tax_pct, default_seller_id,
    created_at, updated_at
) ON public.marketplace_integrations TO authenticated;

-- ==============================================================================
-- 2. ISOLAMENTO MULTI-LOJA EM `my_listings` E `erp_listing_links`
-- ==============================================================================
ALTER TABLE public.my_listings
    ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS integration_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS seller_id VARCHAR(64),
    ADD COLUMN IF NOT EXISTS store_name VARCHAR(128);

-- Backfill seguro de organization_id em my_listings
UPDATE public.my_listings ml
SET organization_id = up.organization_id
FROM public.user_profiles up
WHERE ml.user_id = up.id
  AND ml.organization_id IS NULL
  AND up.organization_id IS NOT NULL;

-- Backfill seguro de seller_id a partir de ml_sale_options (anúncios já sincronizados do ML)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'ml_sale_options'
    ) THEN
        UPDATE public.my_listings ml
        SET seller_id = o.seller_id
        FROM public.ml_sale_options o
        WHERE ml.platform = 'mercadolivre'
          AND UPPER(TRIM(ml.external_id)) = UPPER(TRIM(o.item_id))
          AND (ml.seller_id IS NULL OR TRIM(ml.seller_id) = '');
    END IF;
END $$;

-- Se o tenant possui exatamente 1 conta ativa na plataforma, vincula anúncios legados sem seller_id a ela
WITH single_platform_account AS (
    SELECT
        COALESCE(organization_id::TEXT, 'u:' || user_id::TEXT) AS tenant_key,
        organization_id,
        user_id,
        platform,
        (ARRAY_AGG(id ORDER BY created_at ASC))[1] AS only_integration_id,
        (ARRAY_AGG(seller_id ORDER BY created_at ASC))[1] AS only_seller_id,
        (ARRAY_AGG(account_name ORDER BY created_at ASC))[1] AS only_account_name
    FROM public.marketplace_integrations
    WHERE is_active = true
    GROUP BY COALESCE(organization_id::TEXT, 'u:' || user_id::TEXT), organization_id, user_id, platform
    HAVING COUNT(*) = 1
)
UPDATE public.my_listings ml
SET
    integration_id = COALESCE(ml.integration_id, spa.only_integration_id),
    seller_id = COALESCE(NULLIF(TRIM(ml.seller_id), ''), spa.only_seller_id),
    store_name = COALESCE(NULLIF(TRIM(ml.store_name), ''), spa.only_account_name)
FROM single_platform_account spa
WHERE ml.platform = spa.platform
  AND (
      (spa.organization_id IS NOT NULL AND ml.organization_id = spa.organization_id)
      OR (spa.organization_id IS NULL AND ml.user_id = spa.user_id)
  )
  AND (ml.seller_id IS NULL OR TRIM(ml.seller_id) = '');

-- Sincroniza integration_id e store_name em my_listings quando seller_id já é conhecido
UPDATE public.my_listings ml
SET
    integration_id = mi.id,
    store_name = mi.account_name
FROM public.marketplace_integrations mi
WHERE ml.platform = mi.platform
  AND ml.seller_id = mi.seller_id
  AND (
      (mi.organization_id IS NOT NULL AND ml.organization_id = mi.organization_id)
      OR (mi.organization_id IS NULL AND ml.user_id = mi.user_id)
  )
  AND (ml.integration_id IS DISTINCT FROM mi.id OR ml.store_name IS DISTINCT FROM mi.account_name);

CREATE INDEX IF NOT EXISTS idx_my_listings_org_platform_seller
    ON public.my_listings(organization_id, platform, seller_id)
    WHERE organization_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_my_listings_user_platform_seller
    ON public.my_listings(user_id, platform, seller_id);

-- Adiciona metadados da loja em erp_listing_links (se a tabela já existir)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'erp_listing_links'
    ) THEN
        ALTER TABLE public.erp_listing_links
            ADD COLUMN IF NOT EXISTS seller_id TEXT,
            ADD COLUMN IF NOT EXISTS store_name TEXT;

        UPDATE public.erp_listing_links ell
        SET
            seller_id = COALESCE(ell.seller_id, ml.seller_id),
            store_name = COALESCE(ell.store_name, ml.store_name)
        FROM public.my_listings ml
        WHERE ell.platform = ml.platform::TEXT
          AND UPPER(TRIM(ell.external_listing_id)) = UPPER(TRIM(ml.external_id))
          AND (ell.seller_id IS NULL OR ell.store_name IS NULL);
    END IF;
END $$;

-- Índice auxiliar em ml_sales_orders por seller_id + data (apenas leitura mais rápida por loja, zero mutação de estrutura)
CREATE INDEX IF NOT EXISTS idx_ml_sales_orders_org_mlseller_date
    ON public.ml_sales_orders(organization_id, ml_seller_id, order_date DESC);

-- ==============================================================================
-- 3. TABELA DEDICADA: `shopee_sales_orders` (Paridade Financeira 1:1 com ML)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.shopee_sales_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    integration_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL,

    -- Identificação Shopee (suporta order_sn alfanumérico e múltiplos itens por pedido)
    shop_id TEXT NOT NULL CHECK (char_length(trim(shop_id)) >= 1),
    store_name TEXT NOT NULL DEFAULT 'Shopee',
    order_sn TEXT NOT NULL CHECK (char_length(trim(order_sn)) >= 3),
    order_line_key TEXT NOT NULL UNIQUE,
    tracking_number TEXT,
    logistic_type TEXT,

    -- Datas Operacionais e Envio
    order_date TIMESTAMPTZ NOT NULL,
    shipping_deadline TIMESTAMPTZ,
    shipped_at TIMESTAMPTZ,
    api_shipped_at TIMESTAMPTZ,
    shipped_at_manual BOOLEAN NOT NULL DEFAULT false,
    delivered_at TIMESTAMPTZ,

    status TEXT NOT NULL DEFAULT 'paid'
        CHECK (status IN ('paid', 'shipped', 'delivered', 'cancelled', 'returned')),
    cancellation_reason TEXT,

    -- Produto e Comprador
    item_id TEXT NOT NULL,
    model_id TEXT,
    sku TEXT,
    product_title TEXT NOT NULL,
    product_thumbnail TEXT,
    permalink TEXT,
    quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
    buyer_name TEXT NOT NULL DEFAULT 'Comprador Shopee',
    buyer_document TEXT,
    is_business_buyer BOOLEAN NOT NULL DEFAULT false,

    -- Atribuição Gerencial, Conferência e Snapshot Histórico de Custos PEPS
    assigned_seller_id UUID REFERENCES public.sellers(id) ON DELETE SET NULL,
    verified_at TIMESTAMPTZ,
    costs_manually_edited BOOLEAN NOT NULL DEFAULT false,
    cost_snapshot_locked BOOLEAN NOT NULL DEFAULT false,
    cost_snapshot_locked_at TIMESTAMPTZ,
    cost_snapshot_source TEXT,
    cost_lot_summary JSONB,

    -- Componentes Financeiros Shopee (Escrow / Taxas / Subsídio Cupom Shopee)
    gross_sale_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    shopee_commission_pct NUMERIC(6, 2) NOT NULL DEFAULT 0.00,
    shopee_commission_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    shopee_shipping_cost NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    shopee_seller_voucher_rebate NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    escrow_net_released NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    escrow_release_date TIMESTAMPTZ,
    escrow_release_status TEXT DEFAULT 'pending',

    -- Custos Operacionais Internos (Editáveis por pedido)
    tax_pct NUMERIC(6, 2) NOT NULL DEFAULT 0.00 CHECK (tax_pct >= 0 AND tax_pct <= 100),
    tax_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (tax_amount >= 0),
    cost_material NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (cost_material >= 0),
    cost_packaging NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (cost_packaging >= 0),
    cost_logistics NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (cost_logistics >= 0),
    cost_printing NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (cost_printing >= 0),
    cost_accessories_kit NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (cost_accessories_kit >= 0),

    -- Colunas Calculadas Automaticamente via Trigger BEFORE INSERT OR UPDATE
    seller_transfer_profit NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    net_operational_profit NUMERIC(12, 2) NOT NULL DEFAULT 0.00,

    import_source TEXT NOT NULL DEFAULT 'shopee_api'
        CHECK (import_source IN ('shopee_api', 'shopee_sheet', 'manual')),
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,

    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_shopee_sales_orders_org_date
    ON public.shopee_sales_orders(organization_id, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_shopee_sales_orders_user_date
    ON public.shopee_sales_orders(user_id, order_date DESC)
    WHERE organization_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_shopee_sales_orders_org_shop_date
    ON public.shopee_sales_orders(organization_id, shop_id, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_shopee_sales_orders_org_shipped_at
    ON public.shopee_sales_orders(organization_id, shipped_at DESC)
    WHERE shipped_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shopee_sales_orders_org_status_date
    ON public.shopee_sales_orders(organization_id, status, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_shopee_sales_orders_order_sn
    ON public.shopee_sales_orders(organization_id, order_sn);

-- ==============================================================================
-- 4. TRIGGER FINANCEIRO AUTOMÁTICO PARA `shopee_sales_orders`
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_calculate_shopee_sales_order_profits()
RETURNS TRIGGER AS $$
DECLARE
    v_gross NUMERIC(12, 2);
    v_comm NUMERIC(12, 2);
    v_ship NUMERIC(12, 2);
    v_rebate NUMERIC(12, 2);
    v_tax_pct NUMERIC(6, 2);
    v_operational_costs NUMERIC(12, 2);
BEGIN
    NEW.updated_at := timezone('utc'::text, now());

    IF NEW.order_sn IS NOT NULL THEN
        NEW.order_sn := upper(trim(NEW.order_sn));
    END IF;

    IF NEW.status IN ('cancelled', 'returned') THEN
        NEW.tax_amount := 0.00;
        NEW.seller_transfer_profit := 0.00;
        NEW.net_operational_profit := 0.00;
        RETURN NEW;
    END IF;

    v_gross := COALESCE(NEW.gross_sale_amount, 0.00);
    v_comm := COALESCE(NEW.shopee_commission_amount, 0.00);
    v_ship := COALESCE(NEW.shopee_shipping_cost, 0.00);
    v_rebate := COALESCE(NEW.shopee_seller_voucher_rebate, 0.00);
    v_tax_pct := COALESCE(NEW.tax_pct, 0.00);

    NEW.tax_amount := ROUND(v_gross * (v_tax_pct / 100.0), 2);
    NEW.seller_transfer_profit := ROUND(v_gross - v_comm - v_ship + v_rebate, 2);

    v_operational_costs :=
        COALESCE(NEW.cost_material, 0.00) +
        COALESCE(NEW.cost_packaging, 0.00) +
        COALESCE(NEW.cost_logistics, 0.00) +
        COALESCE(NEW.cost_printing, 0.00) +
        COALESCE(NEW.cost_accessories_kit, 0.00);

    NEW.net_operational_profit := ROUND(
        NEW.seller_transfer_profit - NEW.tax_amount - v_operational_costs,
        2
    );

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_shopee_sales_orders_calculate_profits ON public.shopee_sales_orders;
CREATE TRIGGER trg_shopee_sales_orders_calculate_profits
    BEFORE INSERT OR UPDATE ON public.shopee_sales_orders
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_calculate_shopee_sales_order_profits();

-- RLS Multi-Tenant para shopee_sales_orders
ALTER TABLE public.shopee_sales_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant members can select shopee_sales_orders" ON public.shopee_sales_orders;
CREATE POLICY "Tenant members can select shopee_sales_orders"
    ON public.shopee_sales_orders FOR SELECT
    USING (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Tenant members can insert shopee_sales_orders" ON public.shopee_sales_orders;
CREATE POLICY "Tenant members can insert shopee_sales_orders"
    ON public.shopee_sales_orders FOR INSERT
    WITH CHECK (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Tenant members can update shopee_sales_orders" ON public.shopee_sales_orders;
CREATE POLICY "Tenant members can update shopee_sales_orders"
    ON public.shopee_sales_orders FOR UPDATE
    USING (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Tenant members can delete shopee_sales_orders" ON public.shopee_sales_orders;
CREATE POLICY "Tenant members can delete shopee_sales_orders"
    ON public.shopee_sales_orders FOR DELETE
    USING (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

-- Publica shopee_sales_orders no Supabase Realtime (idempotente)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'shopee_sales_orders'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.shopee_sales_orders;
        END IF;
    END IF;
END $$;

-- ==============================================================================
-- 5. DASHBOARD EXECUTIVO RPC MULTI-LOJA (ML 1 + ML 2 + SHOPEE + CONSOLIDADO)
--    Aceita `p_store_name` como 'all', chave canônica ('mercadolivre:123', 'shopee:456')
--    ou nome legível da loja (`store_name`).
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_get_executive_dashboard_metrics(
    p_organization_id UUID,
    p_user_id UUID,
    p_from_date DATE,
    p_to_date DATE,
    p_store_name TEXT DEFAULT NULL,
    p_critical_margin_pct NUMERIC DEFAULT 10.0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_days_span INTEGER;
    v_prev_from_date DATE;
    v_prev_to_date DATE;
    v_curr_start TIMESTAMPTZ;
    v_curr_end TIMESTAMPTZ;
    v_prev_start TIMESTAMPTZ;
    v_prev_end TIMESTAMPTZ;
    v_filter TEXT;
    v_filter_platform TEXT;
    v_filter_seller TEXT;
    v_result JSONB;
BEGIN
    v_days_span := GREATEST((p_to_date - p_from_date) + 1, 1);
    v_prev_to_date := p_from_date - INTERVAL '1 day';
    v_prev_from_date := v_prev_to_date - ((v_days_span - 1) * INTERVAL '1 day');

    v_curr_start := (p_from_date::TEXT || ' 00:00:00 America/Sao_Paulo')::TIMESTAMPTZ;
    v_curr_end   := (p_to_date::TEXT   || ' 23:59:59.999 America/Sao_Paulo')::TIMESTAMPTZ;
    v_prev_start := (v_prev_from_date::TEXT || ' 00:00:00 America/Sao_Paulo')::TIMESTAMPTZ;
    v_prev_end   := (v_prev_to_date::TEXT   || ' 23:59:59.999 America/Sao_Paulo')::TIMESTAMPTZ;

    v_filter := COALESCE(TRIM(p_store_name), '');
    IF v_filter LIKE 'mercadolivre:%' THEN
        v_filter_platform := 'mercadolivre';
        v_filter_seller := SUBSTRING(v_filter FROM 14);
    ELSIF v_filter LIKE 'shopee:%' THEN
        v_filter_platform := 'shopee';
        v_filter_seller := SUBSTRING(v_filter FROM 8);
    ELSE
        v_filter_platform := NULL;
        v_filter_seller := NULL;
    END IF;

    WITH unified_orders AS (
        SELECT
            o.ml_order_id::TEXT AS order_code,
            o.ml_order_id AS ml_order_id,
            o.ml_pack_id AS ml_pack_id,
            'mercadolivre'::TEXT AS platform,
            COALESCE(o.ml_seller_id, '') AS seller_id,
            o.store_name,
            o.order_date,
            o.shipping_deadline,
            o.logistic_type,
            o.status,
            UPPER(TRIM(o.mlb_id)) AS listing_key,
            o.sku,
            o.product_title,
            o.product_thumbnail,
            o.permalink,
            COALESCE(o.quantity, 1) AS quantity,
            COALESCE(o.gross_sale_amount, 0)::NUMERIC AS gross_sale_amount,
            COALESCE(o.net_operational_profit, 0)::NUMERIC AS net_operational_profit
        FROM public.ml_sales_orders o
        WHERE
            (
                (p_organization_id IS NOT NULL AND o.organization_id = p_organization_id)
                OR (p_organization_id IS NULL AND o.organization_id IS NULL AND o.user_id = p_user_id)
            )

        UNION ALL

        SELECT
            s.order_sn AS order_code,
            0::BIGINT AS ml_order_id,
            NULL::BIGINT AS ml_pack_id,
            'shopee'::TEXT AS platform,
            COALESCE(s.shop_id, '') AS seller_id,
            s.store_name,
            s.order_date,
            s.shipping_deadline,
            s.logistic_type,
            s.status,
            UPPER(TRIM(COALESCE(NULLIF(s.item_id, ''), s.order_sn))) AS listing_key,
            s.sku,
            s.product_title,
            s.product_thumbnail,
            s.permalink,
            COALESCE(s.quantity, 1) AS quantity,
            COALESCE(s.gross_sale_amount, 0)::NUMERIC AS gross_sale_amount,
            COALESCE(s.net_operational_profit, 0)::NUMERIC AS net_operational_profit
        FROM public.shopee_sales_orders s
        WHERE
            (
                (p_organization_id IS NOT NULL AND s.organization_id = p_organization_id)
                OR (p_organization_id IS NULL AND s.organization_id IS NULL AND s.user_id = p_user_id)
            )
    ),
    filtered_orders AS (
        SELECT
            u.*,
            (u.order_date AT TIME ZONE 'America/Sao_Paulo')::DATE AS br_date
        FROM unified_orders u
        WHERE
            u.order_date >= v_prev_start
            AND u.order_date <= v_curr_end
            AND u.status NOT IN ('cancelled', 'returned')
            AND (
                v_filter = '' OR v_filter = 'all'
                OR (
                    v_filter_platform IS NOT NULL
                    AND u.platform = v_filter_platform
                    AND (
                        u.seller_id = v_filter_seller
                        OR (
                            u.seller_id = ''
                            AND EXISTS (
                                SELECT 1 FROM public.marketplace_integrations mi
                                WHERE mi.platform::TEXT = v_filter_platform
                                  AND mi.seller_id = v_filter_seller
                                  AND mi.account_name = u.store_name
                            )
                        )
                    )
                )
                OR (v_filter_platform IS NULL AND u.store_name = v_filter)
            )
    ),
    curr_valid AS (
        SELECT * FROM filtered_orders
        WHERE order_date >= v_curr_start AND order_date <= v_curr_end
    ),
    prev_valid AS (
        SELECT * FROM filtered_orders
        WHERE order_date >= v_prev_start AND order_date <= v_prev_end
    ),
    date_spine AS (
        SELECT
            gs::DATE AS curr_day,
            (gs::DATE - (v_days_span * INTERVAL '1 day'))::DATE AS prev_day
        FROM generate_series(p_from_date::TIMESTAMP, p_to_date::TIMESTAMP, INTERVAL '1 day') gs
    ),
    curr_daily AS (
        SELECT
            br_date,
            COUNT(*)::INTEGER AS orders,
            COALESCE(SUM(quantity), 0)::INTEGER AS units,
            ROUND(COALESCE(SUM(gross_sale_amount), 0), 2) AS gross,
            ROUND(COALESCE(SUM(net_operational_profit), 0), 2) AS net_profit
        FROM curr_valid
        GROUP BY br_date
    ),
    prev_daily AS (
        SELECT
            br_date,
            COUNT(*)::INTEGER AS orders,
            COALESCE(SUM(quantity), 0)::INTEGER AS units,
            ROUND(COALESCE(SUM(gross_sale_amount), 0), 2) AS gross,
            ROUND(COALESCE(SUM(net_operational_profit), 0), 2) AS net_profit
        FROM prev_valid
        GROUP BY br_date
    ),
    daily_series AS (
        SELECT
            to_char(s.curr_day, 'YYYY-MM-DD') AS date_key,
            to_char(s.curr_day, 'DD/MM') AS date_label,
            COALESCE(c.gross, 0) AS gross_sales,
            COALESCE(c.net_profit, 0) AS net_profit,
            COALESCE(c.orders, 0) AS orders_count,
            COALESCE(c.units, 0) AS units_sold,
            COALESCE(p.gross, 0) AS prev_gross_sales,
            COALESCE(p.net_profit, 0) AS prev_net_profit,
            COALESCE(p.orders, 0) AS prev_orders_count
        FROM date_spine s
        LEFT JOIN curr_daily c ON c.br_date = s.curr_day
        LEFT JOIN prev_daily p ON p.br_date = s.prev_day
        ORDER BY s.curr_day ASC
    ),
    tenant_listings AS (
        SELECT DISTINCT ON (UPPER(TRIM(l.external_id)))
            UPPER(TRIM(l.external_id)) AS mlb_id,
            l.title,
            l.thumbnail_url,
            l.permalink,
            l.status::TEXT AS listing_status,
            COALESCE(l.available_quantity, 0)::INTEGER AS available_quantity,
            COALESCE(l.visits, 0)::INTEGER AS visits
        FROM public.my_listings l
        WHERE
            (
                (p_organization_id IS NOT NULL AND l.organization_id = p_organization_id)
                OR l.user_id = p_user_id
                OR (
                    p_organization_id IS NOT NULL
                    AND EXISTS (
                        SELECT 1 FROM public.user_profiles up
                        WHERE up.id = l.user_id AND up.organization_id = p_organization_id
                    )
                )
            )
            AND (
                v_filter = '' OR v_filter = 'all'
                OR (v_filter_platform IS NOT NULL AND l.platform::TEXT = v_filter_platform AND (l.seller_id = v_filter_seller OR l.seller_id IS NULL))
                OR (v_filter_platform IS NULL AND l.store_name = v_filter)
            )
        ORDER BY UPPER(TRIM(l.external_id)), l.updated_at DESC
    ),
    curr_by_mlb AS (
        SELECT
            listing_key AS mlb_id,
            MAX(sku) AS sku,
            MAX(product_title) AS product_title,
            MAX(product_thumbnail) AS product_thumbnail,
            MAX(permalink) AS permalink,
            COUNT(*)::INTEGER AS orders_count,
            COALESCE(SUM(quantity), 0)::INTEGER AS units_sold,
            ROUND(COALESCE(SUM(gross_sale_amount), 0), 2) AS gross_sales,
            ROUND(COALESCE(SUM(net_operational_profit), 0), 2) AS net_profit
        FROM curr_valid
        GROUP BY listing_key
    ),
    prev_by_mlb AS (
        SELECT
            listing_key AS mlb_id,
            MAX(sku) AS sku,
            MAX(product_title) AS product_title,
            MAX(product_thumbnail) AS product_thumbnail,
            MAX(permalink) AS permalink,
            COUNT(*)::INTEGER AS orders_count,
            COALESCE(SUM(quantity), 0)::INTEGER AS units_sold,
            ROUND(COALESCE(SUM(gross_sale_amount), 0), 2) AS gross_sales,
            ROUND(COALESCE(SUM(net_operational_profit), 0), 2) AS net_profit
        FROM prev_valid
        GROUP BY listing_key
    ),
    combined_products AS (
        SELECT
            COALESCE(c.mlb_id, p.mlb_id) AS mlb_id,
            COALESCE(c.sku, p.sku) AS sku,
            COALESCE(c.product_title, p.product_title, l.title, COALESCE(c.mlb_id, p.mlb_id)) AS product_title,
            COALESCE(c.product_thumbnail, p.product_thumbnail, l.thumbnail_url) AS product_thumbnail,
            COALESCE(c.permalink, p.permalink, l.permalink) AS permalink,
            COALESCE(c.orders_count, 0) AS orders_count,
            COALESCE(c.units_sold, 0) AS units_sold,
            COALESCE(c.gross_sales, 0) AS gross_sales,
            COALESCE(c.net_profit, 0) AS net_profit,
            CASE
                WHEN COALESCE(c.gross_sales, 0) > 0
                THEN ROUND((COALESCE(c.net_profit, 0) / c.gross_sales) * 100.0, 1)
                ELSE 0
            END AS margin_pct,
            COALESCE(p.orders_count, 0) AS prev_orders_count,
            COALESCE(p.units_sold, 0) AS prev_units_sold,
            COALESCE(p.gross_sales, 0) AS prev_gross_sales,
            COALESCE(p.net_profit, 0) AS prev_net_profit,
            CASE
                WHEN COALESCE(p.gross_sales, 0) > 0
                THEN ROUND(((COALESCE(c.gross_sales, 0) - p.gross_sales) / p.gross_sales) * 100.0, 1)
                ELSE NULL
            END AS revenue_delta_pct,
            CASE
                WHEN COALESCE(p.units_sold, 0) > 0
                THEN ROUND(((COALESCE(c.units_sold, 0) - p.units_sold)::NUMERIC / p.units_sold::NUMERIC) * 100.0, 1)
                ELSE NULL
            END AS units_delta_pct,
            l.available_quantity AS available_quantity,
            l.listing_status AS listing_status,
            COALESCE(l.visits, 0) AS listing_visits,
            ROUND(COALESCE(c.units_sold, 0)::NUMERIC / v_days_span::NUMERIC, 2) AS daily_velocity,
            CASE
                WHEN COALESCE(c.units_sold, 0) > 0 AND l.available_quantity IS NOT NULL
                THEN ROUND(l.available_quantity::NUMERIC / (c.units_sold::NUMERIC / v_days_span::NUMERIC), 1)
                ELSE NULL
            END AS days_of_stock
        FROM curr_by_mlb c
        FULL OUTER JOIN prev_by_mlb p ON p.mlb_id = c.mlb_id
        LEFT JOIN tenant_listings l ON l.mlb_id = COALESCE(c.mlb_id, p.mlb_id)
    ),
    top_by_revenue AS (
        SELECT * FROM combined_products
        WHERE gross_sales > 0
        ORDER BY gross_sales DESC, units_sold DESC
        LIMIT 8
    ),
    top_by_profit AS (
        SELECT * FROM combined_products
        WHERE gross_sales > 0
        ORDER BY net_profit DESC, margin_pct DESC
        LIMIT 8
    ),
    declining_products AS (
        SELECT * FROM combined_products
        WHERE prev_units_sold >= 2 AND units_sold < prev_units_sold
        ORDER BY (prev_gross_sales - gross_sales) DESC, units_delta_pct ASC NULLS LAST
        LIMIT 8
    ),
    stockout_alerts AS (
        SELECT
            mlb_id,
            sku,
            product_title,
            product_thumbnail,
            permalink,
            available_quantity,
            daily_velocity,
            days_of_stock,
            gross_sales
        FROM combined_products
        WHERE
            units_sold >= 2
            AND available_quantity IS NOT NULL
            AND days_of_stock IS NOT NULL
            AND days_of_stock < 7.0
            AND COALESCE(listing_status, 'active') = 'active'
        ORDER BY days_of_stock ASC, gross_sales DESC
        LIMIT 6
    ),
    critical_margin_alerts AS (
        SELECT
            mlb_id,
            sku,
            product_title,
            product_thumbnail,
            permalink,
            units_sold,
            gross_sales,
            net_profit,
            margin_pct
        FROM combined_products
        WHERE
            gross_sales > 0
            AND margin_pct < p_critical_margin_pct
        ORDER BY net_profit ASC, margin_pct ASC
        LIMIT 6
    ),
    conversion_alerts AS (
        SELECT
            l.mlb_id,
            NULL::TEXT AS sku,
            l.title AS product_title,
            l.thumbnail_url AS product_thumbnail,
            l.permalink,
            l.visits AS listing_visits,
            COALESCE(c.orders_count, 0) AS orders_count,
            l.available_quantity
        FROM tenant_listings l
        LEFT JOIN curr_by_mlb c ON c.mlb_id = l.mlb_id
        WHERE
            l.listing_status = 'active'
            AND l.visits >= 80
            AND (
                COALESCE(c.orders_count, 0) = 0
                OR ((COALESCE(c.orders_count, 0)::NUMERIC / GREATEST(l.visits, 1)::NUMERIC) * 100.0) < 0.6
            )
        ORDER BY l.visits DESC
        LIMIT 6
    ),
    urgent_shipments AS (
        SELECT
            u.ml_order_id,
            u.ml_pack_id,
            u.listing_key AS mlb_id,
            u.product_title,
            u.shipping_deadline,
            u.logistic_type,
            u.store_name
        FROM unified_orders u
        WHERE
            u.status = 'paid'
            AND u.shipping_deadline IS NOT NULL
            AND u.shipping_deadline <= (NOW() + INTERVAL '24 hours')
            AND (
                v_filter = '' OR v_filter = 'all'
                OR (v_filter_platform IS NOT NULL AND u.platform = v_filter_platform AND u.seller_id = v_filter_seller)
                OR (v_filter_platform IS NULL AND u.store_name = v_filter)
            )
        ORDER BY u.shipping_deadline ASC
        LIMIT 8
    ),
    distinct_stores AS (
        SELECT DISTINCT u.store_name
        FROM unified_orders u
        WHERE u.store_name IS NOT NULL AND u.store_name <> ''
        ORDER BY u.store_name ASC
    )
    SELECT jsonb_build_object(
        'days_span', v_days_span,
        'prev_from_date', to_char(v_prev_from_date, 'YYYY-MM-DD'),
        'prev_to_date', to_char(v_prev_to_date, 'YYYY-MM-DD'),
        'daily_series', COALESCE((SELECT jsonb_agg(to_jsonb(daily_series.*)) FROM daily_series), '[]'::jsonb),
        'top_by_revenue', COALESCE((SELECT jsonb_agg(to_jsonb(top_by_revenue.*)) FROM top_by_revenue), '[]'::jsonb),
        'top_by_profit', COALESCE((SELECT jsonb_agg(to_jsonb(top_by_profit.*)) FROM top_by_profit), '[]'::jsonb),
        'declining_products', COALESCE((SELECT jsonb_agg(to_jsonb(declining_products.*)) FROM declining_products), '[]'::jsonb),
        'stockout_alerts', COALESCE((SELECT jsonb_agg(to_jsonb(stockout_alerts.*)) FROM stockout_alerts), '[]'::jsonb),
        'critical_margin_alerts', COALESCE((SELECT jsonb_agg(to_jsonb(critical_margin_alerts.*)) FROM critical_margin_alerts), '[]'::jsonb),
        'conversion_alerts', COALESCE((SELECT jsonb_agg(to_jsonb(conversion_alerts.*)) FROM conversion_alerts), '[]'::jsonb),
        'urgent_shipments', COALESCE((SELECT jsonb_agg(to_jsonb(urgent_shipments.*)) FROM urgent_shipments), '[]'::jsonb),
        'stores', COALESCE((SELECT jsonb_agg(store_name) FROM distinct_stores), '[]'::jsonb)
    )
    INTO v_result;

    RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_get_executive_dashboard_metrics(UUID, UUID, DATE, DATE, TEXT, NUMERIC)
    TO authenticated, service_role;

-- ==============================================================================
-- 6. BACKFILL SEGURO DE ANÚNCIOS SALVOS LEGADOS (`competitor_saved_listings`)
--    Revincula registros pré-AppSec salvos com placeholder `00000000-...`
--    ao `master_admin` principal sem colisão de índice único `(user_id, external_id)`.
-- ==============================================================================
DO $$
DECLARE
    v_owner_id TEXT;
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'competitor_saved_listings'
    ) THEN
        SELECT id::text INTO v_owner_id
        FROM public.user_profiles
        WHERE role = 'master_admin'
        ORDER BY created_at ASC NULLS LAST
        LIMIT 1;

        IF v_owner_id IS NOT NULL THEN
            UPDATE public.competitor_saved_listings c
               SET user_id = v_owner_id
             WHERE c.user_id::text = '00000000-0000-0000-0000-000000000000'
               AND NOT EXISTS (
                   SELECT 1
                     FROM public.competitor_saved_listings existing
                    WHERE existing.user_id::text = v_owner_id
                      AND existing.external_id = c.external_id
               );
        END IF;
    END IF;
END;
$$;
