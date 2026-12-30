-- ============================================================================
-- Migration: Adiciona coluna `informed_delivery_business_days` em freight_quotes_log
-- Separa:
--   - delivery_business_days: Prazo oficial da cotação da transportadora (d.ú.)
--   - informed_delivery_business_days: Prazo informado ao cliente com folga (d.ú.)
-- ============================================================================

ALTER TABLE public.freight_quotes_log
  ADD COLUMN IF NOT EXISTS informed_delivery_business_days integer
  CHECK (informed_delivery_business_days IS NULL OR informed_delivery_business_days >= 0);

NOTIFY pgrst, 'reload schema';
