-- ============================================================================
-- Migration: Histórico de Cotações de Frete (Planilha na Aba Perguntas)
-- Tabela leve (~0.5 KB/registro), multi-tenant com RLS estrito
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.freight_quotes_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  quote_date date NOT NULL DEFAULT CURRENT_DATE,
  channel text NOT NULL DEFAULT 'mercadolivre'
    CHECK (channel IN ('mercadolivre', 'shopee', 'manual')),
  carrier_name text NOT NULL DEFAULT 'Translovato',
  customer_name text,
  kit_label text NOT NULL,
  cep text NOT NULL,
  city text,
  state_uf text,
  listing_item_id text,
  question_id bigint,
  product_invoice_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (product_invoice_value >= 0),
  freight_quote1_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (freight_quote1_amount >= 0),
  delivery_business_days integer CHECK (delivery_business_days IS NULL OR delivery_business_days >= 0),
  quote1_code text,
  full_invoice_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (full_invoice_value >= 0),
  freight_quote2_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (freight_quote2_amount >= 0),
  quote2_code text,
  margin_pct numeric(6,2) NOT NULL DEFAULT 5.00 CHECK (margin_pct >= 0 AND margin_pct <= 100),
  freight_with_margin_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (freight_with_margin_amount >= 0),
  freight_informed_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (freight_informed_amount >= 0),
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_freight_quotes_log_org_date
  ON public.freight_quotes_log (organization_id, quote_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_freight_quotes_log_org_cep
  ON public.freight_quotes_log (organization_id, cep);

ALTER TABLE public.freight_quotes_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "freight_quotes_log_tenant_select" ON public.freight_quotes_log;
CREATE POLICY "freight_quotes_log_tenant_select"
  ON public.freight_quotes_log
  FOR SELECT
  TO authenticated
  USING (organization_id = public.get_current_user_org_id());

REVOKE ALL ON TABLE public.freight_quotes_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.freight_quotes_log TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.freight_quotes_log TO service_role;

NOTIFY pgrst, 'reload schema';
