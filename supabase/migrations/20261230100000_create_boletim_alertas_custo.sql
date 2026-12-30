-- ==============================================================================
-- ERP MARKETPLACES KHRONOS — INTEGRAÇÃO BOLETIM DE ENTRADA & ALERTAS DE CUSTO
-- Migration: 20261230100000_create_boletim_alertas_custo.sql
--
-- Cria:
--   1. public.boletins_entrada_processados (idempotência por message_id + log)
--   2. public.alertas_custo (staging de alterações de custo/IPI e itens não cadastrados;
--      NUNCA sobrescreve custos ou preços automaticamente sem aprovação humana)
-- ==============================================================================

-- 1. Controle idempotente de e-mails / boletins recebidos via Webhook (Google Apps Script)
CREATE TABLE IF NOT EXISTS public.boletins_entrada_processados (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL CHECK (char_length(trim(message_id)) >= 1),
    numero_nf TEXT,
    fornecedor TEXT,
    assunto TEXT,
    remetente TEXT,
    data_recebimento TIMESTAMPTZ,
    itens_extraidos INTEGER NOT NULL DEFAULT 0,
    alertas_gerados INTEGER NOT NULL DEFAULT 0,
    telegram_notificado BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_boletins_entrada_org_message UNIQUE (organization_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_boletins_entrada_org_created
    ON public.boletins_entrada_processados (organization_id, created_at DESC);

-- 2. Tabela principal de Alertas de Custo / IPI / Produtos Não Cadastrados
CREATE TABLE IF NOT EXISTS public.alertas_custo (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL CHECK (char_length(trim(message_id)) >= 1),
    numero_nf TEXT NOT NULL DEFAULT '',
    fornecedor TEXT NOT NULL DEFAULT '',
    codigo_material TEXT NOT NULL CHECK (char_length(trim(codigo_material)) >= 1),
    descricao TEXT NOT NULL DEFAULT '',
    unidade TEXT,
    ncm TEXT,
    quantidade_total NUMERIC(14, 4),
    valor_total_nf NUMERIC(14, 4),
    produto_id UUID REFERENCES public.erp_products(id) ON DELETE SET NULL,
    custo_anterior NUMERIC(14, 4),
    ipi_anterior NUMERIC(7, 4),
    custo_novo NUMERIC(14, 4) NOT NULL CHECK (custo_novo >= 0),
    ipi_novo NUMERIC(7, 4) NOT NULL DEFAULT 0 CHECK (ipi_novo >= 0 AND ipi_novo <= 100),
    custo_final_anterior NUMERIC(14, 4),
    custo_final_novo NUMERIC(14, 4) NOT NULL CHECK (custo_final_novo >= 0),
    variacao_percentual NUMERIC(10, 4),
    tipo TEXT NOT NULL CHECK (tipo IN ('alteracao_custo', 'nao_cadastrado')),
    status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'aprovado', 'ignorado')),
    reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_alertas_custo_org_msg_nf_cod UNIQUE (organization_id, message_id, numero_nf, codigo_material)
);

CREATE INDEX IF NOT EXISTS idx_alertas_custo_org_status_created
    ON public.alertas_custo (organization_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_alertas_custo_org_codigo
    ON public.alertas_custo (organization_id, codigo_material);

CREATE INDEX IF NOT EXISTS idx_alertas_custo_org_produto
    ON public.alertas_custo (organization_id, produto_id)
    WHERE produto_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_alertas_custo_updated_at ON public.alertas_custo;
CREATE TRIGGER trg_alertas_custo_updated_at
    BEFORE UPDATE ON public.alertas_custo
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pricing_set_updated_at();

-- 3. Row Level Security (RLS) Multi-Tenant Estrito
ALTER TABLE public.boletins_entrada_processados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alertas_custo ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS boletins_entrada_select_org ON public.boletins_entrada_processados;
CREATE POLICY boletins_entrada_select_org
    ON public.boletins_entrada_processados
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

DROP POLICY IF EXISTS alertas_custo_select_org ON public.alertas_custo;
CREATE POLICY alertas_custo_select_org
    ON public.alertas_custo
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
