-- ==============================================================================
-- ERP MARKETPLACES KHRONOS — MÓDULO DE PRECIFICAÇÃO E MARGEM DE CONTRIBUIÇÃO
-- Arquivo: docs/precificacao/07-fase3-rollback-e-verificacao.sql (Fase 3.1)
--
-- Contém:
--   PARTE A — Consultas de Verificação Pós-Aplicação com Resultados Esperados
--   PARTE B — Script Completo de Rollback Reversível (DOWN) + Aviso de Dados
--
-- IMPORTANTE: NÃO executar em produção sem backup confirmado e autorização explícita.
-- ==============================================================================

-- ==============================================================================
-- PARTE A — CONSULTAS DE VERIFICAÇÃO PÓS-MIGRATION (COM RESULTADOS ESPERADOS)
-- ==============================================================================

-- A.1 Confirmar existência das 11 tabelas `pricing_*` e RLS habilitado
-- RESULTADO ESPERADO: exatamente 11 linhas, TODAS com `rls_enabled = true` (`t`):
--   1. pricing_audit_logs            | t
--   2. pricing_code_links            | t
--   3. pricing_formula_versions      | t
--   4. pricing_formulas              | t
--   5. pricing_listing_overrides     | t
--   6. pricing_marketplace_fee_rules | t
--   7. pricing_org_settings          | t
--   8. pricing_product_costs         | t
--   9. pricing_profile_versions      | t
--  10. pricing_profiles              | t
--  11. pricing_simulations           | t
SELECT
    tablename,
    rowsecurity AS rls_enabled
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename LIKE 'pricing_%'
ORDER BY tablename;

-- A.2 Confirmar que `organization_id` é `uuid` e `NOT NULL` em 100% das 11 tabelas
-- RESULTADO ESPERADO: exatamente 11 linhas, TODAS com `is_nullable = 'NO'` e `data_type = 'uuid'`.
SELECT
    table_name,
    column_name,
    is_nullable,
    data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name LIKE 'pricing_%'
  AND column_name = 'organization_id'
ORDER BY table_name;

-- A.3 Confirmar políticas RLS por tabela `pricing_*`
-- RESULTADO ESPERADO: exatamente 11 linhas (1 política `<tabela>_tenant_select` por tabela),
-- TODAS com `cmd = 'SELECT'` e `roles = '{authenticated}'` (ZERO políticas de INSERT/UPDATE/DELETE para authenticated).
SELECT
    tablename,
    policyname,
    cmd,
    roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename LIKE 'pricing_%'
ORDER BY tablename, policyname;

-- A.4 Confirmar privilégios (`GRANT`) do papel `authenticated` nas tabelas `pricing_*`
-- RESULTADO ESPERADO: exatamente 11 linhas, TODAS com `privileges = 'SELECT'`
-- (confirmando que `authenticated` NÃO possui INSERT, UPDATE ou DELETE em nenhuma tabela `pricing_*`,
-- nem mesmo em `pricing_audit_logs`).
SELECT
    table_name,
    grantee,
    string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name LIKE 'pricing_%'
  AND grantee IN ('authenticated', 'anon')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- A.5 Confirmar triggers de `updated_at`, imutabilidade e consistência multi-tenant de produto
-- RESULTADO ESPERADO: 15 triggers no total:
--   - 9 triggers `trg_pricing_*_updated_at` (BEFORE UPDATE)
--   - 2 triggers de versão imutável: `trg_pricing_formula_versions_immutable` e `trg_pricing_profile_versions_immutable` (BEFORE DELETE, UPDATE)
--   - 1 trigger append-only de auditoria: `trg_pricing_audit_logs_immutable` (BEFORE DELETE, UPDATE)
--   - 3 triggers multi-tenant de produto ERP: `trg_pricing_product_costs_same_org_product`,
--     `trg_pricing_code_links_same_org_product` e `trg_pricing_simulations_same_org_product` (BEFORE INSERT, UPDATE)
SELECT
    event_object_table AS table_name,
    trigger_name,
    action_timing,
    string_agg(event_manipulation, ', ' ORDER BY event_manipulation) AS events
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table LIKE 'pricing_%'
GROUP BY event_object_table, trigger_name, action_timing
ORDER BY event_object_table, trigger_name;

-- A.6 Confirmar Foreign Keys (incluindo FKs compostas de versão atual e simulação)
-- RESULTADO ESPERADO: todas as FKs internas entre tabelas `pricing_*` incluem `organization_id`;
-- `fk_pricing_formulas_current_version` vincula `(organization_id, id, current_published_version_id)` -> `(organization_id, formula_id, id)`;
-- `fk_pricing_profiles_current_version` vincula `(organization_id, id, current_published_version_id)` -> `(organization_id, profile_id, id)`;
-- `fk_pricing_simulations_profile_ver` vincula `(organization_id, profile_id, profile_version_id, formula_version_id)` -> `(organization_id, profile_id, id, formula_version_id)`.
SELECT
    conrelid::regclass::text AS table_name,
    conname AS constraint_name,
    pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace
  AND conrelid::regclass::text LIKE 'pricing_%'
  AND contype = 'f'
ORDER BY table_name, constraint_name;


-- ==============================================================================
-- PARTE B — SCRIPT DE ROLLBACK REVERSÍVEL (DOWN)
--
-- ⚠️ AVISO CRÍTICO DE PERDA DEFINITIVA DE DADOS DO MÓDULO:
-- Executar o bloco abaixo (`DROP TABLE public.pricing_*`) APAGA PERMANENTEMENTE
-- TODOS OS DADOS armazenados nas 11 tabelas `pricing_*` (configurações de flag/semáforo,
-- perfis customizados, versões de fórmulas, custos/IPI manuais de produtos,
-- vínculos De-Para confirmados, regras de taxas por loja, histórico de simulações
-- salvas e logs de auditoria do módulo).
--
-- • Este rollback só constitui reversão limpa sem perda de negócio ANTES de o
--   módulo entrar em uso real (tabelas com 0 registros de produção).
-- • Após início de uso real, é OBRIGATÓRIO realizar backup/dump prévio das
--   tabelas `pricing_*` (ou confirmar ponto de restauração PITR) antes de
--   executar este script.
-- • Nenhum objeto fora do prefixo `pricing_*` é alterado ou removido.
-- ==============================================================================
/*
BEGIN;

-- 1. Remove FKs circulares de cabeçalho -> versão atual antes do drop das tabelas
ALTER TABLE IF EXISTS public.pricing_profiles
    DROP CONSTRAINT IF EXISTS fk_pricing_profiles_current_version;

ALTER TABLE IF EXISTS public.pricing_formulas
    DROP CONSTRAINT IF EXISTS fk_pricing_formulas_current_version;

-- 2. Remove as 11 tabelas `pricing_*` na ordem inversa das FKs
DROP TABLE IF EXISTS public.pricing_audit_logs;
DROP TABLE IF EXISTS public.pricing_simulations;
DROP TABLE IF EXISTS public.pricing_marketplace_fee_rules;
DROP TABLE IF EXISTS public.pricing_listing_overrides;
DROP TABLE IF EXISTS public.pricing_code_links;
DROP TABLE IF EXISTS public.pricing_product_costs;
DROP TABLE IF EXISTS public.pricing_profile_versions;
DROP TABLE IF EXISTS public.pricing_profiles;
DROP TABLE IF EXISTS public.pricing_formula_versions;
DROP TABLE IF EXISTS public.pricing_formulas;
DROP TABLE IF EXISTS public.pricing_org_settings;

-- 3. Remove funções dedicadas criadas pelo módulo (incluindo eventual helper legado)
DROP FUNCTION IF EXISTS public.fn_pricing_enforce_audit_log_immutability();
DROP FUNCTION IF EXISTS public.fn_pricing_enforce_same_org_erp_product();
DROP FUNCTION IF EXISTS public.fn_pricing_enforce_profile_version_immutability();
DROP FUNCTION IF EXISTS public.fn_pricing_enforce_formula_version_immutability();
DROP FUNCTION IF EXISTS public.fn_pricing_is_org_master_admin(UUID);
DROP FUNCTION IF EXISTS public.fn_pricing_set_updated_at();

NOTIFY pgrst, 'reload schema';

COMMIT;
*/
