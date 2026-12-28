-- ==============================================================================
-- ERP MARKETPLACES KHRONOS — MÓDULO DE PRECIFICAÇÃO E MARGEM DE CONTRIBUIÇÃO
-- Migration: 20261223200000_create_pricing_module_schema.sql (Fase 3.1 Hardened)
--
-- GARANTIAS ESTRITAS DE SEGURANÇA, CONSISTÊNCIA E ZERO REGRESSÃO:
--   1. 100% ADITIVA E FALHA ALTO: cria EXCLUSIVAMENTE tabelas (`CREATE TABLE`
--      puro, sem `IF NOT EXISTS`), índices, funções, triggers e políticas com
--      prefixo `pricing_*`. NENHUMA tabela, coluna, view, extensão, RPC ou
--      trigger pré-existente do ERP é alterada ou removida.
--   2. MULTI-TENANT E CONSISTÊNCIA ESTRITA:
--      - `organization_id UUID NOT NULL` com FK para `public.organizations(id)`
--        em 100% das 11 tabelas novas.
--      - FKs compostas amarram `current_published_version_id` à própria fórmula
--        ou perfil `(organization_id, id, current_published_version_id)` e
--        amarram `pricing_simulations` a `(organization_id, profile_id,
--        profile_version_id, formula_version_id)`.
--      - Trigger dedicado `fn_pricing_enforce_same_org_erp_product()` impede que
--        `product_id` / `internal_product_id` aponte para produto de outra org,
--        sem precisar alterar a tabela existente `public.erp_products`.
--   3. FEATURE FLAG FAIL-CLOSED: `pricing_org_settings.module_enabled` nasce
--      `false` por padrão; apenas `master_admin` (via API server-side auditada)
--      pode ativá-la.
--   4. IMUTABILIDADE NO BANCO: triggers bloqueiam edição/exclusão de versões já
--      publicadas (`status IN ('published', 'archived')`) e impedem adulteração
--      (`UPDATE`/`DELETE`) de `pricing_audit_logs`.
--   5. RLS × RBAC BLINDADO: RLS habilitado nas 11 tabelas; papel `authenticated`
--      possui APENAS `SELECT` isolado por `organization_id` (zero `INSERT`,
--      `UPDATE` ou `DELETE` direto via PostgREST). Toda escrita ocorre
--      exclusivamente via `service_role` nas APIs server-side (que validam
--      autenticação, feature flag, RBAC, preview e auditoria).
-- ==============================================================================

-- Função dedicada de updated_at para o módulo de precificação
CREATE OR REPLACE FUNCTION public.fn_pricing_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
END;
$$;

-- Trigger dedicado para impedir referência cruzada entre organizações para `public.erp_products`
-- sem precisar executar `ALTER TABLE` na tabela pré-existente `erp_products`
CREATE OR REPLACE FUNCTION public.fn_pricing_enforce_same_org_erp_product()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_prod_id UUID;
    v_prod_org_id UUID;
BEGIN
    IF TG_TABLE_NAME = 'pricing_product_costs' THEN
        v_prod_id := NEW.product_id;
    ELSE
        v_prod_id := NEW.internal_product_id;
    END IF;

    IF v_prod_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT ep.organization_id
      INTO v_prod_org_id
      FROM public.erp_products ep
     WHERE ep.id = v_prod_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Produto interno (%) não encontrado em erp_products.', v_prod_id;
    END IF;

    IF v_prod_org_id IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'Violação multi-tenant: o produto interno (%) pertence a outra organização.', v_prod_id;
    END IF;

    RETURN NEW;
END;
$$;

-- ==============================================================================
-- 1. TABELA: pricing_org_settings (Feature Flag Server-Side & Semáforo por Org)
-- ==============================================================================
CREATE TABLE public.pricing_org_settings (
    organization_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
    module_enabled BOOLEAN NOT NULL DEFAULT false,
    semaphore_red_max_pct NUMERIC(6, 2) NOT NULL DEFAULT 10.00
        CHECK (semaphore_red_max_pct >= 0 AND semaphore_red_max_pct <= 100),
    semaphore_yellow_max_pct NUMERIC(6, 2) NOT NULL DEFAULT 20.00
        CHECK (semaphore_yellow_max_pct >= semaphore_red_max_pct AND semaphore_yellow_max_pct <= 100),
    stale_sync_threshold_hours INTEGER NOT NULL DEFAULT 48
        CHECK (stale_sync_threshold_hours >= 1 AND stale_sync_threshold_hours <= 8760),
    default_rounding_mode TEXT NOT NULL DEFAULT 'cents_90_up'
        CHECK (default_rounding_mode IN ('none', 'cents_90_up', 'cents_90_nearest', 'cents_99_up', 'cents_99_nearest')),
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TRIGGER trg_pricing_org_settings_updated_at
    BEFORE UPDATE ON public.pricing_org_settings
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 2. TABELA: pricing_formulas (Cabeçalho de Fórmulas Fiscais/Comerciais)
-- ==============================================================================
CREATE TABLE public.pricing_formulas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    slug TEXT NOT NULL CHECK (char_length(trim(slug)) >= 2 AND char_length(slug) <= 80),
    name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 160),
    description TEXT,
    family_hint TEXT NOT NULL DEFAULT 'custom'
        CHECK (family_hint IN ('ttd_478', 'cs', 'custom')),
    is_system_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    current_published_version_id UUID,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_pricing_formulas_org_slug UNIQUE (organization_id, slug),
    CONSTRAINT uq_pricing_formulas_org_id UNIQUE (organization_id, id)
);

CREATE INDEX idx_pricing_formulas_org_active
    ON public.pricing_formulas (organization_id, is_active);

CREATE TRIGGER trg_pricing_formulas_updated_at
    BEFORE UPDATE ON public.pricing_formulas
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 3. TABELA: pricing_formula_versions (Versões Imutáveis de Fórmulas AST)
-- ==============================================================================
CREATE TABLE public.pricing_formula_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    formula_id UUID NOT NULL,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'published', 'archived')),
    steps_definition JSONB NOT NULL CHECK (jsonb_typeof(steps_definition) = 'array'),
    output_bindings JSONB NOT NULL CHECK (jsonb_typeof(output_bindings) = 'object'),
    reverse_price_expression TEXT,
    validation_preview_snapshot JSONB,
    change_notes TEXT,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    published_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    published_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT fk_pricing_formula_versions_formula
        FOREIGN KEY (organization_id, formula_id)
        REFERENCES public.pricing_formulas (organization_id, id)
        ON DELETE CASCADE,
    CONSTRAINT uq_pricing_formula_versions_num UNIQUE (formula_id, version_number),
    CONSTRAINT uq_pricing_formula_versions_org_id UNIQUE (organization_id, id),
    CONSTRAINT uq_pricing_formula_versions_org_formula_id UNIQUE (organization_id, formula_id, id),
    CONSTRAINT chk_pricing_formula_versions_pub_ts
        CHECK (status = 'draft' OR published_at IS NOT NULL)
);

CREATE INDEX idx_pricing_formula_versions_org_formula
    ON public.pricing_formula_versions (organization_id, formula_id, version_number DESC);

-- FK composta estrita: `current_published_version_id` DEVE pertencer à mesma organização E à mesma `formula_id`
ALTER TABLE public.pricing_formulas
    ADD CONSTRAINT fk_pricing_formulas_current_version
    FOREIGN KEY (organization_id, id, current_published_version_id)
    REFERENCES public.pricing_formula_versions (organization_id, formula_id, id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TRIGGER trg_pricing_formula_versions_updated_at
    BEFORE UPDATE ON public.pricing_formula_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- Trigger de Imutabilidade Estrita para versões publicadas/arquivadas de fórmula
CREATE OR REPLACE FUNCTION public.fn_pricing_enforce_formula_version_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- Permite exclusão apenas se a própria organização/fórmula pai já foi removida via ON DELETE CASCADE
        IF OLD.status IN ('published', 'archived')
           AND EXISTS (SELECT 1 FROM public.pricing_formulas pf WHERE pf.id = OLD.formula_id)
        THEN
            RAISE EXCEPTION 'Versões publicadas de fórmulas são imutáveis e não podem ser removidas (id=%).', OLD.id;
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND OLD.status IN ('published', 'archived') THEN
        IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
           OR NEW.formula_id IS DISTINCT FROM OLD.formula_id
           OR NEW.version_number IS DISTINCT FROM OLD.version_number
           OR NEW.steps_definition IS DISTINCT FROM OLD.steps_definition
           OR NEW.output_bindings IS DISTINCT FROM OLD.output_bindings
           OR NEW.reverse_price_expression IS DISTINCT FROM OLD.reverse_price_expression
           OR NEW.published_at IS DISTINCT FROM OLD.published_at
           OR NEW.published_by IS DISTINCT FROM OLD.published_by
           OR NEW.status = 'draft'
        THEN
            RAISE EXCEPTION 'Versão publicada de fórmula é imutável; crie uma nova versão para editar (id=%).', OLD.id;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pricing_formula_versions_immutable
    BEFORE UPDATE OR DELETE ON public.pricing_formula_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_enforce_formula_version_immutability();

-- ==============================================================================
-- 4. TABELA: pricing_profiles (Cabeçalho de Perfis de Precificação)
-- ==============================================================================
CREATE TABLE public.pricing_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    slug TEXT NOT NULL CHECK (char_length(trim(slug)) >= 2 AND char_length(slug) <= 80),
    name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2 AND char_length(name) <= 160),
    description TEXT,
    family TEXT NOT NULL CHECK (family IN ('ttd_478', 'cs', 'custom')),
    is_system_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    valid_from DATE,
    valid_to DATE CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
    current_published_version_id UUID,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_pricing_profiles_org_slug UNIQUE (organization_id, slug),
    CONSTRAINT uq_pricing_profiles_org_id UNIQUE (organization_id, id)
);

CREATE INDEX idx_pricing_profiles_org_active
    ON public.pricing_profiles (organization_id, is_active);

CREATE TRIGGER trg_pricing_profiles_updated_at
    BEFORE UPDATE ON public.pricing_profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 5. TABELA: pricing_profile_versions (Versões Imutáveis de Parâmetros do Perfil)
-- ==============================================================================
CREATE TABLE public.pricing_profile_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    profile_id UUID NOT NULL,
    version_number INTEGER NOT NULL CHECK (version_number >= 1),
    status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'published', 'archived')),
    formula_version_id UUID NOT NULL,
    cost_type TEXT NOT NULL
        CHECK (cost_type IN ('compra_antes_dos_creditos', 'com_credito', 'liquido')),
    ipi_type TEXT NOT NULL
        CHECK (ipi_type IN ('entrada', 'saida')),
    parameters JSONB NOT NULL CHECK (jsonb_typeof(parameters) = 'object'),
    validation_preview_snapshot JSONB,
    change_notes TEXT,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    published_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    published_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT fk_pricing_profile_versions_profile
        FOREIGN KEY (organization_id, profile_id)
        REFERENCES public.pricing_profiles (organization_id, id)
        ON DELETE CASCADE,
    CONSTRAINT fk_pricing_profile_versions_formula_ver
        FOREIGN KEY (organization_id, formula_version_id)
        REFERENCES public.pricing_formula_versions (organization_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT uq_pricing_profile_versions_num UNIQUE (profile_id, version_number),
    CONSTRAINT uq_pricing_profile_versions_org_id UNIQUE (organization_id, id),
    CONSTRAINT uq_pricing_profile_versions_org_profile_id UNIQUE (organization_id, profile_id, id),
    CONSTRAINT uq_pricing_profile_versions_org_profile_id_formula
        UNIQUE (organization_id, profile_id, id, formula_version_id),
    CONSTRAINT chk_pricing_profile_versions_pub_ts
        CHECK (status = 'draft' OR published_at IS NOT NULL)
);

CREATE INDEX idx_pricing_profile_versions_org_profile
    ON public.pricing_profile_versions (organization_id, profile_id, version_number DESC);

-- FK composta estrita: `current_published_version_id` DEVE pertencer à mesma organização E ao mesmo `profile_id`
ALTER TABLE public.pricing_profiles
    ADD CONSTRAINT fk_pricing_profiles_current_version
    FOREIGN KEY (organization_id, id, current_published_version_id)
    REFERENCES public.pricing_profile_versions (organization_id, profile_id, id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TRIGGER trg_pricing_profile_versions_updated_at
    BEFORE UPDATE ON public.pricing_profile_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- Trigger de Imutabilidade Estrita para versões publicadas/arquivadas de perfil
CREATE OR REPLACE FUNCTION public.fn_pricing_enforce_profile_version_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status IN ('published', 'archived')
           AND EXISTS (SELECT 1 FROM public.pricing_profiles pp WHERE pp.id = OLD.profile_id)
        THEN
            RAISE EXCEPTION 'Versões publicadas de perfis são imutáveis e não podem ser removidas (id=%).', OLD.id;
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND OLD.status IN ('published', 'archived') THEN
        IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
           OR NEW.profile_id IS DISTINCT FROM OLD.profile_id
           OR NEW.version_number IS DISTINCT FROM OLD.version_number
           OR NEW.formula_version_id IS DISTINCT FROM OLD.formula_version_id
           OR NEW.cost_type IS DISTINCT FROM OLD.cost_type
           OR NEW.ipi_type IS DISTINCT FROM OLD.ipi_type
           OR NEW.parameters IS DISTINCT FROM OLD.parameters
           OR NEW.published_at IS DISTINCT FROM OLD.published_at
           OR NEW.published_by IS DISTINCT FROM OLD.published_by
           OR NEW.status = 'draft'
        THEN
            RAISE EXCEPTION 'Versão publicada de perfil é imutável; crie uma nova versão para editar (id=%).', OLD.id;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pricing_profile_versions_immutable
    BEFORE UPDATE OR DELETE ON public.pricing_profile_versions
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_enforce_profile_version_immutability();

-- ==============================================================================
-- 6. TABELA: pricing_product_costs (Extensão 1:1 com erp_products + Protheus Staging)
-- ==============================================================================
CREATE TABLE public.pricing_product_costs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES public.erp_products(id) ON DELETE CASCADE,
    default_profile_id UUID,
    cost_amount NUMERIC(14, 4) CHECK (cost_amount IS NULL OR cost_amount >= 0),
    cost_source TEXT NOT NULL DEFAULT 'manual'
        CHECK (cost_source IN ('manual', 'protheus')),
    cost_updated_at TIMESTAMPTZ,
    ipi_pct_points NUMERIC(7, 4)
        CHECK (ipi_pct_points IS NULL OR (ipi_pct_points >= 0 AND ipi_pct_points <= 100)),
    ipi_source TEXT NOT NULL DEFAULT 'manual'
        CHECK (ipi_source IN ('manual', 'protheus')),
    ipi_updated_at TIMESTAMPTZ,
    pending_protheus_cost NUMERIC(14, 4)
        CHECK (pending_protheus_cost IS NULL OR pending_protheus_cost >= 0),
    pending_protheus_ipi_pct_points NUMERIC(7, 4)
        CHECK (pending_protheus_ipi_pct_points IS NULL OR (pending_protheus_ipi_pct_points >= 0 AND pending_protheus_ipi_pct_points <= 100)),
    pending_protheus_synced_at TIMESTAMPTZ,
    has_protheus_divergence BOOLEAN NOT NULL DEFAULT false,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_pricing_product_costs_org_product UNIQUE (organization_id, product_id),
    CONSTRAINT fk_pricing_product_costs_default_profile
        FOREIGN KEY (organization_id, default_profile_id)
        REFERENCES public.pricing_profiles (organization_id, id)
        ON DELETE SET NULL
);

CREATE INDEX idx_pricing_product_costs_org_divergence
    ON public.pricing_product_costs (organization_id, has_protheus_divergence)
    WHERE has_protheus_divergence = true;

CREATE TRIGGER trg_pricing_product_costs_same_org_product
    BEFORE INSERT OR UPDATE ON public.pricing_product_costs
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_enforce_same_org_erp_product();

CREATE TRIGGER trg_pricing_product_costs_updated_at
    BEFORE UPDATE ON public.pricing_product_costs
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 7. TABELA: pricing_code_links (Correspondência De-Para Protheus / ML / Shopee)
-- ==============================================================================
CREATE TABLE public.pricing_code_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    internal_product_id UUID NOT NULL REFERENCES public.erp_products(id) ON DELETE CASCADE,
    external_system TEXT NOT NULL
        CHECK (external_system IN ('protheus', 'mercadolivre_sku', 'shopee_sku')),
    seller_id TEXT NOT NULL DEFAULT '',
    external_code TEXT NOT NULL
        CHECK (char_length(trim(external_code)) >= 1 AND char_length(external_code) <= 160),
    canonical_listing_key TEXT,
    link_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (link_status IN ('pending', 'suggested', 'confirmed', 'rejected')),
    match_reason TEXT NOT NULL DEFAULT 'manual'
        CHECK (match_reason IN ('exact_sku', 'ean', 'similar_code', 'similar_title', 'spreadsheet_import', 'existing_erp_link', 'manual')),
    confidence_score NUMERIC(5, 2) NOT NULL DEFAULT 100.00
        CHECK (confidence_score >= 0 AND confidence_score <= 100),
    notes TEXT,
    suggested_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    confirmed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT chk_pricing_code_links_manual_confirmation
        CHECK (link_status <> 'confirmed' OR confirmed_at IS NOT NULL)
);

-- Cada código externo confirmado em um sistema/loja aponta para UM ÚNICO produto interno na organização
CREATE UNIQUE INDEX uq_pricing_code_links_confirmed
    ON public.pricing_code_links (organization_id, external_system, seller_id, upper(trim(external_code)))
    WHERE link_status = 'confirmed';

-- Evita duplicar a mesma sugestão para o mesmo produto interno + código externo
CREATE UNIQUE INDEX uq_pricing_code_links_pair
    ON public.pricing_code_links (organization_id, internal_product_id, external_system, seller_id, upper(trim(external_code)));

CREATE INDEX idx_pricing_code_links_org_status
    ON public.pricing_code_links (organization_id, link_status, external_system);

CREATE INDEX idx_pricing_code_links_org_product
    ON public.pricing_code_links (organization_id, internal_product_id);

CREATE TRIGGER trg_pricing_code_links_same_org_product
    BEFORE INSERT OR UPDATE ON public.pricing_code_links
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_enforce_same_org_erp_product();

CREATE TRIGGER trg_pricing_code_links_updated_at
    BEFORE UPDATE ON public.pricing_code_links
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 8. TABELA: pricing_listing_overrides (Perfil, Overrides Manuais & Cache Cotação ML)
-- ==============================================================================
CREATE TABLE public.pricing_listing_overrides (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    canonical_listing_key TEXT NOT NULL CHECK (char_length(trim(canonical_listing_key)) >= 5),
    platform TEXT NOT NULL CHECK (platform IN ('mercadolivre', 'shopee')),
    seller_id TEXT NOT NULL CHECK (char_length(trim(seller_id)) >= 1),
    external_item_id TEXT NOT NULL CHECK (char_length(trim(external_item_id)) >= 1),
    external_variation_id TEXT NOT NULL DEFAULT 'root' CHECK (char_length(trim(external_variation_id)) >= 1),
    profile_id UUID,
    manual_cost_rs NUMERIC(14, 4) CHECK (manual_cost_rs IS NULL OR manual_cost_rs >= 0),
    manual_ipi_pct_points NUMERIC(7, 4)
        CHECK (manual_ipi_pct_points IS NULL OR (manual_ipi_pct_points >= 0 AND manual_ipi_pct_points <= 100)),
    manual_rebate_rs NUMERIC(14, 4) CHECK (manual_rebate_rs IS NULL OR manual_rebate_rs >= 0),
    preferred_price_mode TEXT NOT NULL DEFAULT 'active_promo'
        CHECK (preferred_price_mode IN ('active_promo', 'base_full')),
    cached_ml_quote JSONB,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_pricing_listing_overrides_org_key UNIQUE (organization_id, canonical_listing_key),
    CONSTRAINT fk_pricing_listing_overrides_profile
        FOREIGN KEY (organization_id, profile_id)
        REFERENCES public.pricing_profiles (organization_id, id)
        ON DELETE SET NULL
);

CREATE INDEX idx_pricing_listing_overrides_org_platform
    ON public.pricing_listing_overrides (organization_id, platform, seller_id);

CREATE TRIGGER trg_pricing_listing_overrides_updated_at
    BEFORE UPDATE ON public.pricing_listing_overrides
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 9. TABELA: pricing_marketplace_fee_rules (Faixas Configuráveis por Loja/Canal)
-- ==============================================================================
CREATE TABLE public.pricing_marketplace_fee_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('mercadolivre', 'shopee')),
    seller_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL CHECK (char_length(trim(name)) >= 2),
    tiers JSONB NOT NULL CHECK (jsonb_typeof(tiers) = 'array'),
    is_active BOOLEAN NOT NULL DEFAULT true,
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_pricing_fee_rules_org_platform_seller UNIQUE (organization_id, platform, seller_id)
);

CREATE TRIGGER trg_pricing_marketplace_fee_rules_updated_at
    BEFORE UPDATE ON public.pricing_marketplace_fee_rules
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- ==============================================================================
-- 10. TABELA: pricing_simulations (Histórico Salvo c/ FKs Compostas + Snapshots)
-- ==============================================================================
CREATE TABLE public.pricing_simulations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    canonical_listing_key TEXT NOT NULL CHECK (char_length(trim(canonical_listing_key)) >= 5),
    platform TEXT NOT NULL CHECK (platform IN ('mercadolivre', 'shopee')),
    seller_id TEXT NOT NULL,
    external_item_id TEXT NOT NULL,
    external_variation_id TEXT NOT NULL DEFAULT 'root',
    internal_product_id UUID REFERENCES public.erp_products(id) ON DELETE SET NULL,
    profile_id UUID NOT NULL,
    profile_version_id UUID NOT NULL,
    formula_version_id UUID NOT NULL,
    simulation_mode TEXT NOT NULL
        CHECK (simulation_mode IN ('price_to_margin', 'margin_to_price')),
    simulated_price_rs NUMERIC(14, 2) NOT NULL CHECK (simulated_price_rs >= 0),
    target_margin_pct_points NUMERIC(8, 4),
    net_revenue_rs NUMERIC(14, 2) NOT NULL,
    margin_rs NUMERIC(14, 2) NOT NULL,
    margin_pct_on_net_revenue NUMERIC(8, 4),
    is_loss BOOLEAN NOT NULL DEFAULT false,
    inputs_snapshot JSONB NOT NULL CHECK (jsonb_typeof(inputs_snapshot) = 'object'),
    sourced_values_snapshot JSONB NOT NULL CHECK (jsonb_typeof(sourced_values_snapshot) = 'object'),
    profile_version_snapshot JSONB NOT NULL CHECK (jsonb_typeof(profile_version_snapshot) = 'object'),
    formula_version_snapshot JSONB NOT NULL CHECK (jsonb_typeof(formula_version_snapshot) = 'object'),
    result_breakdown_snapshot JSONB NOT NULL CHECK (jsonb_typeof(result_breakdown_snapshot) = 'object'),
    notes TEXT,
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT fk_pricing_simulations_profile
        FOREIGN KEY (organization_id, profile_id)
        REFERENCES public.pricing_profiles (organization_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT fk_pricing_simulations_profile_ver
        FOREIGN KEY (organization_id, profile_id, profile_version_id, formula_version_id)
        REFERENCES public.pricing_profile_versions (organization_id, profile_id, id, formula_version_id)
        ON DELETE RESTRICT,
    CONSTRAINT fk_pricing_simulations_formula_ver
        FOREIGN KEY (organization_id, formula_version_id)
        REFERENCES public.pricing_formula_versions (organization_id, id)
        ON DELETE RESTRICT
);

CREATE INDEX idx_pricing_simulations_org_listing_date
    ON public.pricing_simulations (organization_id, canonical_listing_key, created_at DESC);

CREATE INDEX idx_pricing_simulations_org_created
    ON public.pricing_simulations (organization_id, created_at DESC);

CREATE TRIGGER trg_pricing_simulations_same_org_product
    BEFORE INSERT OR UPDATE ON public.pricing_simulations
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_enforce_same_org_erp_product();

-- ==============================================================================
-- 11. TABELA: pricing_audit_logs (Auditoria Append-Only de Flag, Publicações e Vínculos)
-- ==============================================================================
CREATE TABLE public.pricing_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    actor_email TEXT,
    actor_role TEXT NOT NULL,
    action_type TEXT NOT NULL
        CHECK (action_type IN (
            'feature_flag_toggled',
            'org_settings_updated',
            'formula_draft_saved',
            'formula_version_published',
            'formula_toggled',
            'profile_draft_saved',
            'profile_version_published',
            'profile_toggled',
            'fee_rule_updated',
            'code_link_confirmed',
            'code_link_rejected',
            'code_links_bulk_imported',
            'sku_cost_updated',
            'protheus_divergence_resolved'
        )),
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    before_state JSONB,
    after_state JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX idx_pricing_audit_logs_org_created
    ON public.pricing_audit_logs (organization_id, created_at DESC);

CREATE INDEX idx_pricing_audit_logs_org_action
    ON public.pricing_audit_logs (organization_id, action_type, created_at DESC);

CREATE OR REPLACE FUNCTION public.fn_pricing_enforce_audit_log_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Registros de auditoria em pricing_audit_logs são imutáveis e não podem ser alterados (id=%).', OLD.id;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = OLD.organization_id) THEN
            RAISE EXCEPTION 'Registros de auditoria em pricing_audit_logs são imutáveis e não podem ser excluídos (id=%).', OLD.id;
        END IF;
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pricing_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON public.pricing_audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_enforce_audit_log_immutability();

-- ==============================================================================
-- 12. ROW LEVEL SECURITY (RLS) × RBAC BLINDADO NAS 11 TABELAS `pricing_*`
--   - `authenticated`: EXCLUSIVAMENTE `SELECT` isolado por `organization_id`.
--     Zero `INSERT`, `UPDATE` ou `DELETE` direto no PostgREST (impede bypass
--     do RBAC, da feature flag, do preview comparativo e da auditoria).
--   - `service_role`: escrita controlada pelas APIs server-side do módulo.
--   - `pricing_audit_logs`: NUNCA aceita `INSERT` de `authenticated`, e nem
--     `service_role` possui `UPDATE`/`DELETE`.
-- ==============================================================================
DO $$
DECLARE
    tbl TEXT;
    has_anon BOOLEAN;
BEGIN
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon;

    FOREACH tbl IN ARRAY ARRAY[
        'pricing_org_settings',
        'pricing_formulas',
        'pricing_formula_versions',
        'pricing_profiles',
        'pricing_profile_versions',
        'pricing_product_costs',
        'pricing_code_links',
        'pricing_listing_overrides',
        'pricing_marketplace_fee_rules',
        'pricing_simulations',
        'pricing_audit_logs'
    ]
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, authenticated;', tbl);
        IF has_anon THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', tbl);
        END IF;

        EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated;', tbl);

        EXECUTE format('DROP POLICY IF EXISTS "%I_tenant_select" ON public.%I;', tbl, tbl);
        EXECUTE format(
            'CREATE POLICY "%I_tenant_select" ON public.%I FOR SELECT TO authenticated USING (organization_id = public.get_current_user_org_id());',
            tbl, tbl
        );
    END LOOP;
END;
$$;

GRANT SELECT, INSERT, UPDATE ON TABLE public.pricing_org_settings TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_formulas TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_formula_versions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_profiles TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_profile_versions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_product_costs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_code_links TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_listing_overrides TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pricing_marketplace_fee_rules TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.pricing_simulations TO service_role;
GRANT SELECT, INSERT ON TABLE public.pricing_audit_logs TO service_role;

NOTIFY pgrst, 'reload schema';
