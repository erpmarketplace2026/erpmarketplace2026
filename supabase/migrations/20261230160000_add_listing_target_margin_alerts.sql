-- ==============================================================================
-- ERP MARKETPLACES KHRONOS — METAS DE MARGEM POR ANÚNCIO (ALERTA BAIXO & ALTO)
-- Migration: 20261230160000_add_listing_target_margin_alerts.sql
--
-- Adiciona 2 colunas leves em `public.pricing_listing_overrides`:
--   - target_margin_pct_points: margem-alvo definida por anúncio (ex: 30%)
--     * Caiu abaixo -> Alerta Vermelho
--   - target_margin_high_delta_pct: folga acima da meta para alerta de margem
--     muito alta (padrão +5 p.p. -> ex: meta 30% avisa se bater >= 35%, sinalizando
--     possível saída de campanha promocional ou queda relevante de custo)
-- ==============================================================================

ALTER TABLE public.pricing_listing_overrides
    ADD COLUMN IF NOT EXISTS target_margin_pct_points NUMERIC(7, 4)
        CHECK (
            target_margin_pct_points IS NULL
            OR (target_margin_pct_points >= 0 AND target_margin_pct_points < 100)
        ),
    ADD COLUMN IF NOT EXISTS target_margin_high_delta_pct NUMERIC(7, 4)
        NOT NULL DEFAULT 5.00
        CHECK (
            target_margin_high_delta_pct >= 0.5
            AND target_margin_high_delta_pct <= 100
        );

NOTIFY pgrst, 'reload schema';
