-- ==============================================================================
-- ERP MARKETPLACES KHRONOS — MÓDULO CUSTOS PROTHEUS (BOLETIM DE ENTRADA)
-- Migration: 20261230120000_create_protheus_custos_module.sql
--
-- Projetado para máxima eficiência de armazenamento no plano gratuito do Supabase:
--   - NUNCA grava texto bruto do .txt; apenas metadados enxutos e valores numéricos.
--   - 3 tabelas dedicadas e isoladas (zero alteração em tabelas existentes do ERP):
--       1) public.protheus_boletins_processados (idempotência por message_id)
--       2) public.protheus_custos_triagem (1 linha por codigo_material)
--       3) public.protheus_custos_historico (série temporal p/ gráfico anual)
-- ==============================================================================

-- Limpeza segura caso a migration de rascunho anterior tenha sido testada
DROP TABLE IF EXISTS public.alertas_custo;
DROP TABLE IF EXISTS public.boletins_entrada_processados;

-- Helper local de updated_at (idempotente)
CREATE OR REPLACE FUNCTION public.fn_protheus_custos_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
END;
$$;

-- ==============================================================================
-- 1. TABELA: protheus_boletins_processados (Controle idempotente de message_id)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.protheus_boletins_processados (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL CHECK (char_length(trim(message_id)) >= 1),
    numero_nf TEXT,
    fornecedor TEXT,
    data_entrada DATE,
    total_itens INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_protheus_boletins_org_msg UNIQUE (organization_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_protheus_boletins_org_created
    ON public.protheus_boletins_processados (organization_id, created_at DESC);

-- ==============================================================================
-- 2. TABELA: protheus_custos_triagem (1 linha atual consolidada por codigo_material)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.protheus_custos_triagem (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    codigo_material TEXT NOT NULL CHECK (char_length(trim(codigo_material)) >= 1),
    descricao TEXT NOT NULL DEFAULT '',
    unidade TEXT,
    ncm TEXT,
    fornecedor TEXT,
    ultima_nf TEXT,
    data_ultima_entrada DATE,
    custo_anterior NUMERIC(14, 4),
    custo_atual NUMERIC(14, 4) NOT NULL CHECK (custo_atual >= 0),
    ipi_anterior NUMERIC(6, 2),
    ipi_atual NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (ipi_atual >= 0 AND ipi_atual <= 100),
    custo_final_anterior NUMERIC(14, 4),
    custo_final_atual NUMERIC(14, 4) NOT NULL CHECK (custo_final_atual >= 0),
    variacao_custo_pct NUMERIC(8, 2),
    variacao_ipi_diff NUMERIC(6, 2),
    status TEXT NOT NULL DEFAULT 'novo'
        CHECK (status IN ('novo', 'alterado', 'sincronizado', 'ignorado')),
    alteracao_pendente BOOLEAN NOT NULL DEFAULT false,
    produto_erp_id UUID REFERENCES public.erp_products(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_protheus_triagem_org_codigo UNIQUE (organization_id, codigo_material)
);

CREATE INDEX IF NOT EXISTS idx_protheus_triagem_org_pendente
    ON public.protheus_custos_triagem (organization_id, alteracao_pendente, status);

CREATE INDEX IF NOT EXISTS idx_protheus_triagem_org_updated
    ON public.protheus_custos_triagem (organization_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_protheus_triagem_org_prod
    ON public.protheus_custos_triagem (organization_id, produto_erp_id)
    WHERE produto_erp_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_protheus_custos_triagem_updated_at ON public.protheus_custos_triagem;
CREATE TRIGGER trg_protheus_custos_triagem_updated_at
    BEFORE UPDATE ON public.protheus_custos_triagem
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_protheus_custos_set_updated_at();

-- ==============================================================================
-- 3. TABELA: protheus_custos_historico (Série temporal ao longo dos meses/anos)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.protheus_custos_historico (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    codigo_material TEXT NOT NULL CHECK (char_length(trim(codigo_material)) >= 1),
    numero_nf TEXT NOT NULL CHECK (char_length(trim(numero_nf)) >= 1),
    fornecedor TEXT,
    data_entrada DATE NOT NULL,
    quantidade NUMERIC(14, 2) NOT NULL DEFAULT 0,
    custo_unitario NUMERIC(14, 4) NOT NULL CHECK (custo_unitario >= 0),
    ipi NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (ipi >= 0 AND ipi <= 100),
    custo_final NUMERIC(14, 4) NOT NULL CHECK (custo_final >= 0),
    variacao_pct NUMERIC(8, 2),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_protheus_historico_org_cod_nf UNIQUE (organization_id, codigo_material, numero_nf)
);

CREATE INDEX IF NOT EXISTS idx_protheus_historico_cod_data
    ON public.protheus_custos_historico (organization_id, codigo_material, data_entrada DESC, created_at DESC);

-- ==============================================================================
-- 4. Row Level Security (RLS) Multi-Tenant Estrito
-- ==============================================================================
ALTER TABLE public.protheus_boletins_processados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.protheus_custos_triagem ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.protheus_custos_historico ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS protheus_boletins_select_org ON public.protheus_boletins_processados;
CREATE POLICY protheus_boletins_select_org
    ON public.protheus_boletins_processados
    FOR SELECT
    TO authenticated
    USING (
        organization_id IN (
            SELECT up.organization_id
              FROM public.user_profiles up
             WHERE up.id = auth.uid()
               AND up.organization_id IS NOT NULL
        )
    );

DROP POLICY IF EXISTS protheus_triagem_select_org ON public.protheus_custos_triagem;
CREATE POLICY protheus_triagem_select_org
    ON public.protheus_custos_triagem
    FOR SELECT
    TO authenticated
    USING (
        organization_id IN (
            SELECT up.organization_id
              FROM public.user_profiles up
             WHERE up.id = auth.uid()
               AND up.organization_id IS NOT NULL
        )
    );

DROP POLICY IF EXISTS protheus_historico_select_org ON public.protheus_custos_historico;
CREATE POLICY protheus_historico_select_org
    ON public.protheus_custos_historico
    FOR SELECT
    TO authenticated
    USING (
        organization_id IN (
            SELECT up.organization_id
              FROM public.user_profiles up
             WHERE up.id = auth.uid()
               AND up.organization_id IS NOT NULL
        )
    );
