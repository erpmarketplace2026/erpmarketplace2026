# Relatório de Conclusão — Fase 3 & Patch Fase 3.1 (Migration Aditiva Hardened, Execução Real em PostgreSQL 16.6, RLS × RBAC, Repositório Multi-Tenant, APIs e Testes)

- **Data da Conclusão:** 24/12/2026
- **Branch Ativa:** `feat/aba-precificacao`
- **Escopo Executado:** Fase 3 + Patch obrigatório de correções **Fase 3.1** (migration 100% aditiva `pricing_*` com `$$ ... $$` íntegro, `CREATE TABLE` puro sem `pgcrypto`, RLS `SELECT`-only para `authenticated` e escrita exclusiva `service_role`, FKs compostas de versão/simulação, triggers multi-tenant `erp_products`, execução **real** em PostgreSQL 16.6 descartável com verificação e ciclo `UP → DOWN → UP` de rollback, separação `read_only` simulação efêmera vs `finance+` salvamento, preview comparativo obrigatório sem atalho em `POST` e `PATCH`, blindagem de propriedade/rate-limit/cache em `ml-quote`, `49 / 49` testes e `typecheck` limpo)
- **Proibições Respeitadas:** Zero telas/UI (Fase 4), zero alterações no sync ML/Shopee, zero escritas em APIs de marketplace, zero novas dependências npm, `package-lock.json` intocado fora do commit e **nenhuma escrita executada pelo agente no banco remoto/produção**

> **⚠️ AVISO CRÍTICO DE MIGRAÇÃO SUPABASE (NÃO APLICAR AINDA — PASSO SEPARADO):**
> 1. Nenhum comando de escrita foi executado pelo agente no banco remoto/produção.
> 2. Uma verificação estritamente somente leitura (`GET /rest/v1/`) confirmou que a última migration pré-existente no repositório é `20261201110000_ml_catalog_exact_parity.sql` (portanto `20261223200000_create_pricing_module_schema.sql` é estritamente posterior), e identificou que no projeto Supabase configurado em `.env.local` existem as 11 tabelas `pricing_*` da versão 3.0 **completamente vazias (`0` linhas em todas as 11 tabelas)**.
> 3. Como a migration Fase 3.1 agora usa `CREATE TABLE` puro (para falhar alto e nunca mascarar schema divergente), **somente após sua aprovação explícita do passo de banco e confirmação de backup/PITR**, basta executar a Parte B (Rollback) sobre essas tabelas de `0` linhas e em seguida aplicar `20261223200000_create_pricing_module_schema.sql` v3.1, conferindo com as consultas da Parte A.

---

## 1. Resumo Objetivo das Correções da Fase 3.1

| Item da Revisão | Causa Identificada | Correção Aplicada na Fase 3.1 |
|---|---|---|
| **1. Dollar quoting (`$$ ... $$`) + Execução Real em Banco Descartável** | O gerador do relatório anterior usou `String.prototype.replace(alvo, stringSql)` em JS, que colapsa `$$` para um único `$` na string substituta; além disso, o teste SQL anterior era apenas regex estático. | Confirmado/garantido `$$ ... $$` em 100% das funções e blocos `DO` nos arquivos `.sql` e corrigido o gerador do relatório com callback `() => ...` + asserção automática de integridade `$$`. Subido cluster **PostgreSQL 16.6 real descartável** (`initdb` + `postgres` porta `55439`) e executados de verdade a migration (60 comandos), as 6 consultas de verificação, 13 provas negativas/positivas de RLS/FK/triggers e o ciclo `UP → DOWN → UP` de rollback. |
| **2. RLS × RBAC (`authenticated` furando API via PostgREST)** | As tabelas `pricing_*` possuíam policies e `GRANT`s de `INSERT/UPDATE/DELETE` para `authenticated` (inclusive `INSERT` em `pricing_audit_logs`). | Aplicada a correção preferida: `REVOKE ALL` de `PUBLIC`, `anon` e `authenticated`, concedendo **apenas `GRANT SELECT` e 1 policy `FOR SELECT` isolada por `organization_id`** a `authenticated` nas 11 tabelas. Toda escrita passa exclusivamente por `service_role` nas APIs server-side. `pricing_audit_logs` nunca aceita `INSERT` de `authenticated`, não concede `UPDATE/DELETE` nem a `service_role` e possui trigger append-only `trg_pricing_audit_logs_immutable`. |
| **3. Consistência Multi-Tenant em FKs (`erp_products`, `current_published_version_id`, `pricing_simulations`)** | `product_id`/`internal_product_id` referenciavam apenas `erp_products(id)`; `current_published_version_id` validava só `organization_id`; `pricing_simulations` não amarrava `profile_version_id` ao `profile_id`. | Adicionado trigger `fn_pricing_enforce_same_org_erp_product()` em `pricing_product_costs`, `pricing_code_links` e `pricing_simulations` (sem alterar `erp_products`) + validação no repositório; criadas FKs compostas `FOREIGN KEY (organization_id, id, current_published_version_id)` em `pricing_formulas` e `pricing_profiles`; criada FK composta quádrupla `FOREIGN KEY (organization_id, profile_id, profile_version_id, formula_version_id)` em `pricing_simulations`. |
| **4. `pgcrypto`, `CREATE TABLE` puro, Timestamp e Desvio Declarado da Flag** | `CREATE EXTENSION pgcrypto` desnecessário no PG 13+; `CREATE TABLE IF NOT EXISTS` podia mascarar schema antigo; desvio de `pricing_org_settings` não declarado. | Removido `CREATE EXTENSION pgcrypto`; trocado `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` por `CREATE TABLE` / `CREATE INDEX` puros (falha alto); confirmado `20261223200000 > 20261201110000`; declarado formalmente na Seção 6 o desvio de `pricing_org_settings` em relação a `organizations.settings`. |
| **5. APIs (`read_only` simulação efêmera, preview sem atalho no `POST`, blindagem `ml-quote`)** | Permissão `simulate` não separava simulação efêmera de salvamento; `POST` com `publishImmediately` não exigia confirmação de preview; `ml-quote` permitia consulta sem checar posse da loja/item no catálogo da org, sem rate-limit e gravava cache para `read_only`. | Separadas ações `simulate` (liberada a `read_only` quando `saveSnapshot = false` e `persistSelectedProfileOnListing = false`) e `save_simulation` (`finance+`); `POST` e `PATCH` de perfis e fórmulas exigem `previewConfirmed: true` + execução server-side do preview comparativo (`previewProfileCandidateSideBySide` / `previewFormulaCandidateSideBySide`) gravando `validation_preview_snapshot`; `ml-quote` valida posse de `sellerId` + `externalItemId` na organização antes de qualquer chamada externa, aplica rate-limit por usuário/org (`429`), limita o cache a 15 entradas por anúncio e só persiste cache para `finance+` (`draft`). |
| **6. Consultas de Verificação com Resultado Esperado & Aviso de Rollback** | Consultas da Parte A não traziam gabarito objetivo e Parte B não alertava sobre destruição de dados pós-uso. | Documentado o resultado exato esperado em cada consulta (`A.1` a `A.6`) e incluído aviso explícito de perda permanente de dados `pricing_*` na Parte B. |

---

## 2. Arquivos da Fase 3 (23 Arquivos de Código/SQL/Testes + Relatório 08)

- **Arquivos existentes do ERP alterados:** **`0` arquivos** (`package-lock.json` mantido fora do commit).
- **Arquivos novos do módulo (Fase 3 + Fase 3.1):**
  1. `supabase/migrations/20261223200000_create_pricing_module_schema.sql`
  2. `docs/precificacao/07-fase3-rollback-e-verificacao.sql`
  3. `docs/precificacao/08-relatorio-conclusao-fase3.md` e `08-relatorio-conclusao-fase3.pdf`
  4. `apps/web/src/lib/pricing/feature-flag.ts`
  5. `apps/web/src/lib/pricing/pricing-repository.ts`
  6. `apps/web/src/lib/pricing/depara-engine.ts`
  7. `apps/web/src/lib/pricing/protheus-contract.ts`
  8. `apps/web/src/lib/pricing/ml-readonly-quote.ts`
  9. `apps/web/src/lib/pricing/api-handlers.ts`
  10. `apps/web/src/lib/validators/pricing.ts`
  11. `apps/web/src/lib/pricing/__tests__/pricing-phase3.test.ts`
  12. 13 rotas Next.js em `apps/web/src/app/api/pricing/` (`feature-status`, `listings`, `simulations`, `profiles`, `profiles/[id]`, `formulas`, `formulas/[id]`, `formulas/preview`, `fee-rules`, `sku-costs`, `code-links`, `code-links/import`, `ml-quote`).

### Matriz Atualizada de Permissões HTTP (`/api/pricing/*`)

| Endpoint | Métodos | Regra de Acesso (com Flag Ligada) |
|---|---|---|
| `/api/pricing/feature-status` | `GET`, `PATCH` | `GET`: qualquer autenticado da org (mesmo c/ flag desligada) / `PATCH`: somente `master_admin` (auditado). |
| `/api/pricing/listings` | `GET`, `POST` | `GET`: `read_only`+ / `POST` sem salvar (`saveSnapshot=false`): `read_only`+ / `POST` salvando snapshot ou fixando perfil: `finance`+. |
| `/api/pricing/simulations` | `GET` | `read_only`+. |
| `/api/pricing/profiles` e `/profiles/[id]` | `GET`, `POST`, `PUT`, `PATCH` | `GET`: `read_only`+ / `POST` ou `PUT` (rascunho): `finance`+ / `POST` (`publishImmediately=true`) ou `PATCH` (`publish_draft`, `rollback_to_version`, `activate`, `deactivate`): somente `master_admin` + `previewConfirmed: true` + preview comparativo server-side (auditado). |
| `/api/pricing/formulas`, `/formulas/[id]`, `/formulas/preview` | `GET`, `POST`, `PUT`, `PATCH` | `GET`: `read_only`+ / `POST /preview`, `POST` ou `PUT` (rascunho): `finance`+ / `POST` (`publishImmediately=true`) ou `PATCH`: somente `master_admin` + `previewConfirmed: true` + preview comparativo server-side (auditado). |
| `/api/pricing/fee-rules`, `/sku-costs`, `/code-links`, `/code-links/import` | `GET`, `PUT`, `POST` | `GET`: `read_only`+ / `PUT` e `POST`: `finance`+ (auditado). |
| `/api/pricing/ml-quote` | `GET` | `read_only`+ (valida posse de `sellerId` + `MLB` na org e aplica rate-limit `429`; gravação de `cached_ml_quote` no banco ocorre **somente** para `finance`+). |

---

## 3. Saída Real da Execução no PostgreSQL 16.6 Descartável (Migration, Verificação, Provas RLS/FK/Triggers e Rollback `UP → DOWN → UP`)

Executado em cluster PostgreSQL 16.6 real isolado (`initdb` + `postgres` em `127.0.0.1:55439`, destruído ao final):

```text
=== 1. INICIALIZANDO CLUSTER POSTGRESQL 16.6 DESCARTÁVEL ===
Engine ativa: PostgreSQL 16.6, compiled by Visual C++ build 1942, 64-bit

=== 2. CRIANDO SCHEMA-BASE MÍNIMO DO ERP / SUPABASE AUTH ===
Tabelas-base mínimas (auth.users, organizations, user_profiles, erp_products, roles Supabase) criadas.

=== 3. EXECUTANDO MIGRATION REAL: 20261223200000_create_pricing_module_schema.sql ===
Comandos executados com sucesso (60): CREATE FUNCTION, CREATE FUNCTION, CREATE TABLE, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, ALTER TABLE, CREATE TRIGGER, CREATE FUNCTION, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, ALTER TABLE, CREATE TRIGGER, CREATE FUNCTION, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE TRIGGER, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE INDEX, CREATE INDEX, CREATE INDEX, CREATE TRIGGER, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE TRIGGER, CREATE TABLE, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE INDEX, CREATE TRIGGER, CREATE TABLE, CREATE INDEX, CREATE INDEX, CREATE FUNCTION, CREATE TRIGGER, DO, GRANT, GRANT, GRANT, GRANT, GRANT, GRANT, GRANT, GRANT, GRANT, GRANT, GRANT, NOTIFY

=== 4. EXECUTANDO CONSULTAS DE VERIFICAÇÃO (07-fase3-rollback-e-verificacao.sql PARTE A) ===

--- A.1 Existência das 11 tabelas pricing_* e RLS habilitado (esperado: 11 linhas, rls_enabled = t) ---
tablename                     | rls_enabled
------------------------------+------------
pricing_audit_logs            | t          
pricing_code_links            | t          
pricing_formula_versions      | t          
pricing_formulas              | t          
pricing_listing_overrides     | t          
pricing_marketplace_fee_rules | t          
pricing_org_settings          | t          
pricing_product_costs         | t          
pricing_profile_versions      | t          
pricing_profiles              | t          
pricing_simulations           | t          
(11 rows)

--- A.2 organization_id UUID NOT NULL nas 11 tabelas (esperado: 11 linhas, is_nullable = NO) ---
table_name                    | column_name     | is_nullable | data_type
------------------------------+-----------------+-------------+----------
pricing_audit_logs            | organization_id | NO          | uuid     
pricing_code_links            | organization_id | NO          | uuid     
pricing_formula_versions      | organization_id | NO          | uuid     
pricing_formulas              | organization_id | NO          | uuid     
pricing_listing_overrides     | organization_id | NO          | uuid     
pricing_marketplace_fee_rules | organization_id | NO          | uuid     
pricing_org_settings          | organization_id | NO          | uuid     
pricing_product_costs         | organization_id | NO          | uuid     
pricing_profile_versions      | organization_id | NO          | uuid     
pricing_profiles              | organization_id | NO          | uuid     
pricing_simulations           | organization_id | NO          | uuid     
(11 rows)

--- A.3 Políticas RLS ativas (esperado: 11 linhas, apenas SELECT para {authenticated}) ---
tablename                     | policyname                                  | cmd    | roles          
------------------------------+---------------------------------------------+--------+----------------
pricing_audit_logs            | pricing_audit_logs_tenant_select            | SELECT | {authenticated}
pricing_code_links            | pricing_code_links_tenant_select            | SELECT | {authenticated}
pricing_formula_versions      | pricing_formula_versions_tenant_select      | SELECT | {authenticated}
pricing_formulas              | pricing_formulas_tenant_select              | SELECT | {authenticated}
pricing_listing_overrides     | pricing_listing_overrides_tenant_select     | SELECT | {authenticated}
pricing_marketplace_fee_rules | pricing_marketplace_fee_rules_tenant_select | SELECT | {authenticated}
pricing_org_settings          | pricing_org_settings_tenant_select          | SELECT | {authenticated}
pricing_product_costs         | pricing_product_costs_tenant_select         | SELECT | {authenticated}
pricing_profile_versions      | pricing_profile_versions_tenant_select      | SELECT | {authenticated}
pricing_profiles              | pricing_profiles_tenant_select              | SELECT | {authenticated}
pricing_simulations           | pricing_simulations_tenant_select           | SELECT | {authenticated}
(11 rows)

--- A.4 GRANTs de authenticated/anon (esperado: 11 linhas, apenas SELECT para authenticated) ---
table_name                    | grantee       | privileges
------------------------------+---------------+-----------
pricing_audit_logs            | authenticated | SELECT    
pricing_code_links            | authenticated | SELECT    
pricing_formula_versions      | authenticated | SELECT    
pricing_formulas              | authenticated | SELECT    
pricing_listing_overrides     | authenticated | SELECT    
pricing_marketplace_fee_rules | authenticated | SELECT    
pricing_org_settings          | authenticated | SELECT    
pricing_product_costs         | authenticated | SELECT    
pricing_profile_versions      | authenticated | SELECT    
pricing_profiles              | authenticated | SELECT    
pricing_simulations           | authenticated | SELECT    
(11 rows)

--- A.5 Triggers ativos (esperado: 15 triggers entre updated_at, imutabilidade e same_org_product) ---
table_name                    | trigger_name                                 | action_timing | events        
------------------------------+----------------------------------------------+---------------+---------------
pricing_audit_logs            | trg_pricing_audit_logs_immutable             | BEFORE        | DELETE, UPDATE
pricing_code_links            | trg_pricing_code_links_same_org_product      | BEFORE        | INSERT, UPDATE
pricing_code_links            | trg_pricing_code_links_updated_at            | BEFORE        | UPDATE        
pricing_formula_versions      | trg_pricing_formula_versions_immutable       | BEFORE        | DELETE, UPDATE
pricing_formula_versions      | trg_pricing_formula_versions_updated_at      | BEFORE        | UPDATE        
pricing_formulas              | trg_pricing_formulas_updated_at              | BEFORE        | UPDATE        
pricing_listing_overrides     | trg_pricing_listing_overrides_updated_at     | BEFORE        | UPDATE        
pricing_marketplace_fee_rules | trg_pricing_marketplace_fee_rules_updated_at | BEFORE        | UPDATE        
pricing_org_settings          | trg_pricing_org_settings_updated_at          | BEFORE        | UPDATE        
pricing_product_costs         | trg_pricing_product_costs_same_org_product   | BEFORE        | INSERT, UPDATE
pricing_product_costs         | trg_pricing_product_costs_updated_at         | BEFORE        | UPDATE        
pricing_profile_versions      | trg_pricing_profile_versions_immutable       | BEFORE        | DELETE, UPDATE
pricing_profile_versions      | trg_pricing_profile_versions_updated_at      | BEFORE        | UPDATE        
pricing_profiles              | trg_pricing_profiles_updated_at              | BEFORE        | UPDATE        
pricing_simulations           | trg_pricing_simulations_same_org_product     | BEFORE        | INSERT, UPDATE
(15 rows)

--- A.6 Foreign Keys compostas multi-tenant ---
table_name                    | constraint_name                                    | definition                                                                                                                                                                                   
------------------------------+----------------------------------------------------+----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
pricing_audit_logs            | pricing_audit_logs_actor_user_id_fkey              | FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                     
pricing_audit_logs            | pricing_audit_logs_organization_id_fkey            | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_code_links            | pricing_code_links_confirmed_by_fkey               | FOREIGN KEY (confirmed_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                      
pricing_code_links            | pricing_code_links_internal_product_id_fkey        | FOREIGN KEY (internal_product_id) REFERENCES erp_products(id) ON DELETE CASCADE                                                                                                              
pricing_code_links            | pricing_code_links_organization_id_fkey            | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_formula_versions      | fk_pricing_formula_versions_formula                | FOREIGN KEY (organization_id, formula_id) REFERENCES pricing_formulas(organization_id, id) ON DELETE CASCADE                                                                                 
pricing_formula_versions      | pricing_formula_versions_created_by_fkey           | FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_formula_versions      | pricing_formula_versions_organization_id_fkey      | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_formula_versions      | pricing_formula_versions_published_by_fkey         | FOREIGN KEY (published_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                      
pricing_formulas              | fk_pricing_formulas_current_version                | FOREIGN KEY (organization_id, id, current_published_version_id) REFERENCES pricing_formula_versions(organization_id, formula_id, id) DEFERRABLE INITIALLY DEFERRED                           
pricing_formulas              | pricing_formulas_created_by_fkey                   | FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_formulas              | pricing_formulas_organization_id_fkey              | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_listing_overrides     | fk_pricing_listing_overrides_profile               | FOREIGN KEY (organization_id, profile_id) REFERENCES pricing_profiles(organization_id, id) ON DELETE SET NULL                                                                                
pricing_listing_overrides     | pricing_listing_overrides_organization_id_fkey     | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_listing_overrides     | pricing_listing_overrides_updated_by_fkey          | FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_marketplace_fee_rules | pricing_marketplace_fee_rules_organization_id_fkey | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_marketplace_fee_rules | pricing_marketplace_fee_rules_updated_by_fkey      | FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_org_settings          | pricing_org_settings_organization_id_fkey          | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_org_settings          | pricing_org_settings_updated_by_fkey               | FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_product_costs         | fk_pricing_product_costs_default_profile           | FOREIGN KEY (organization_id, default_profile_id) REFERENCES pricing_profiles(organization_id, id) ON DELETE SET NULL                                                                        
pricing_product_costs         | pricing_product_costs_organization_id_fkey         | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_product_costs         | pricing_product_costs_product_id_fkey              | FOREIGN KEY (product_id) REFERENCES erp_products(id) ON DELETE CASCADE                                                                                                                       
pricing_product_costs         | pricing_product_costs_updated_by_fkey              | FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_profile_versions      | fk_pricing_profile_versions_formula_ver            | FOREIGN KEY (organization_id, formula_version_id) REFERENCES pricing_formula_versions(organization_id, id) ON DELETE RESTRICT                                                                
pricing_profile_versions      | fk_pricing_profile_versions_profile                | FOREIGN KEY (organization_id, profile_id) REFERENCES pricing_profiles(organization_id, id) ON DELETE CASCADE                                                                                 
pricing_profile_versions      | pricing_profile_versions_created_by_fkey           | FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_profile_versions      | pricing_profile_versions_organization_id_fkey      | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_profile_versions      | pricing_profile_versions_published_by_fkey         | FOREIGN KEY (published_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                      
pricing_profiles              | fk_pricing_profiles_current_version                | FOREIGN KEY (organization_id, id, current_published_version_id) REFERENCES pricing_profile_versions(organization_id, profile_id, id) DEFERRABLE INITIALLY DEFERRED                           
pricing_profiles              | pricing_profiles_created_by_fkey                   | FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_profiles              | pricing_profiles_organization_id_fkey              | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
pricing_simulations           | fk_pricing_simulations_formula_ver                 | FOREIGN KEY (organization_id, formula_version_id) REFERENCES pricing_formula_versions(organization_id, id) ON DELETE RESTRICT                                                                
pricing_simulations           | fk_pricing_simulations_profile                     | FOREIGN KEY (organization_id, profile_id) REFERENCES pricing_profiles(organization_id, id) ON DELETE RESTRICT                                                                                
pricing_simulations           | fk_pricing_simulations_profile_ver                 | FOREIGN KEY (organization_id, profile_id, profile_version_id, formula_version_id) REFERENCES pricing_profile_versions(organization_id, profile_id, id, formula_version_id) ON DELETE RESTRICT
pricing_simulations           | pricing_simulations_created_by_fkey                | FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL                                                                                                                        
pricing_simulations           | pricing_simulations_internal_product_id_fkey       | FOREIGN KEY (internal_product_id) REFERENCES erp_products(id) ON DELETE SET NULL                                                                                                             
pricing_simulations           | pricing_simulations_organization_id_fkey           | FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE                                                                                                                 
(37 rows)

=== 5. TESTANDO PROVAS DE SEGURANÇA EM RUNTIME NO POSTGRESQL 16.6 (RLS × RBAC, FKs COMPOSTAS E TRIGGERS) ===
5.1 [RLS SELECT] Usuário authenticated da Org A enxerga apenas fórmulas da Org A: form_a1, form_a2 (Org B invisível)
5.2 [RLS × RBAC] Tentativa direta de INSERT em pricing_audit_logs por authenticated -> BLOCKED AS EXPECTED [42501]: permission denied for table pricing_audit_logs
5.3 [RLS × RBAC] Tentativa direta de UPDATE em pricing_formula_versions por authenticated -> BLOCKED AS EXPECTED [42501]: permission denied for table pricing_formula_versions
5.4 [RLS × RBAC] Tentativa direta de INSERT em pricing_product_costs por authenticated -> BLOCKED AS EXPECTED [42501]: permission denied for table pricing_product_costs
5.5 [RLS × RBAC] Tentativa direta de UPDATE em pricing_org_settings por authenticated -> BLOCKED AS EXPECTED [42501]: permission denied for table pricing_org_settings
5.6 [Trigger Multi-Tenant erp_products] Org A apontando product_id para produto da Org B -> BLOCKED AS EXPECTED [P0001]: Violação multi-tenant: o produto interno (bbbb9999-2222-4222-8222-222222222222) pertence a outra organização.
5.7 [FK Composta Fórmula] Apontar current_published_version_id de Formula A1 para versão de Formula A2 -> BLOCKED AS EXPECTED [23503]: insert or update on table "pricing_formulas" violates foreign key constraint "fk_pricing_formulas_current_version"
5.8 [FK Composta Perfil] Apontar current_published_version_id de Perfil A1 para versão de Perfil A2 -> BLOCKED AS EXPECTED [23503]: insert or update on table "pricing_profiles" violates foreign key constraint "fk_pricing_profiles_current_version"
5.9 [FK Composta Simulação] Salvar simulação com profile_id A1 mas profile_version_id de Perfil A2 -> BLOCKED AS EXPECTED [23503]: insert or update on table "pricing_simulations" violates foreign key constraint "fk_pricing_simulations_profile_ver"
5.10 [Trigger Imutabilidade Fórmula] UPDATE em versão publicada -> BLOCKED AS EXPECTED [P0001]: Versão publicada de fórmula é imutável; crie uma nova versão para editar (id=f1000001-1111-4111-8111-111111111111).
5.11 [Trigger Imutabilidade Perfil] DELETE em versão publicada -> BLOCKED AS EXPECTED [P0001]: Versões publicadas de perfis são imutáveis e não podem ser removidas (id=c1000001-1111-4111-8111-111111111111).
5.12a [GRANT Blindado Auditoria] DELETE em pricing_audit_logs por service_role -> BLOCKED AS EXPECTED [42501]: permission denied for table pricing_audit_logs
5.12b [Trigger Imutabilidade Auditoria] DELETE em pricing_audit_logs mesmo por superuser postgres -> BLOCKED AS EXPECTED [P0001]: Registros de auditoria em pricing_audit_logs são imutáveis e não podem ser excluídos (id=2d0fa8e8-cee8-4388-aeab-af5249f62193).
5.13 [ON DELETE CASCADE] Exclusão de organização temporária Org C limpou filhos/versões sem impasse de FK circular.

=== 6. TESTANDO ROLLBACK REAL (07-fase3-rollback-e-verificacao.sql PARTE B) ===
Comandos de rollback executados (22): BEGIN, ALTER TABLE, ALTER TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP TABLE, DROP FUNCTION, DROP FUNCTION, DROP FUNCTION, DROP FUNCTION, DROP FUNCTION, DROP FUNCTION, NOTIFY, COMMIT
Tabelas pricing_* restantes pós-rollback: 0 (esperado: 0)
Funções fn_pricing_* restantes pós-rollback: 0 (esperado: 0)
Produtos ERP pré-existentes preservados intactos: 2 (esperado: 2)

=== 7. RE-APLICANDO MIGRATION PÓS-ROLLBACK (CICLO UP -> DOWN -> UP) ===
Re-aplicação concluída com sucesso (60 comandos). Ciclo UP -> DOWN -> UP 100% aprovado!
```

---

## 4. Resultado Completo dos Testes (`49 / 49` Aprovados) e Typecheck

- **`npm test`:** **`49 / 49` testes aprovados (`0` falhas, `TEST_EXIT: 0`)**
  - `30` testes pré-existentes do ERP (PPF, Catálogo ML, Conciliação/Envios ML, Webhooks ML, Multi-Loja e Shopee)
  - `12` suítes do motor puro da Fase 2 (`pricing-engine.test.ts`)
  - `7` suítes completas da Fase 3 + Fase 3.1 (`pricing-phase3.test.ts`), incluindo todas as novas asserções de dollar-quoting, RLS `SELECT`-only, simulação efêmera por `read_only`, obrigatoriedade de `previewConfirmed` sem atalho em `POST`/`PATCH`, posse/rate-limit/cache em `ml-quote` e bloqueio de `internalProductId` entre organizações.
- **`npm run typecheck` (`@crm/types`):** **`0` erros (`TYPES_TC_EXIT: 0`)**
- **`npx tsc --noEmit -p apps/web/tsconfig.json` (`@crm/web`):** **`0` erros (`WEB_TC_EXIT: 0`)**
- **`npm run lint`:** estado pré-existente inalterado (`apps/web` sem `.eslintrc*` configurado no repositório).

---

## 5. Desvios Declarados em Relação ao Plano Inicial

1. **Armazenamento da Feature Flag em `public.pricing_org_settings` em vez de `public.organizations.settings`:**
   - **Motivo técnico:** a condição estrita da Fase 3 determinou criar exclusivamente tabelas novas `pricing_*` sem alterar nenhuma tabela existente (`ALTER TABLE public.organizations` evitado caso alguma instância não tivesse coluna JSONB padronizada ou exigisse constraint em tabela central). Além disso, `pricing_org_settings` oferece tipagem forte e `CHECK` constraints nativas para `module_enabled` (`DEFAULT false`), limites do semáforo (`red <= yellow`), horas de defasagem de sync e modo padrão de arredondamento psicológico, com RLS dedicado e auditoria obrigatória em `pricing_audit_logs`.

---

## 6. Anexo A — SQL Completo da Migration Hardened (`supabase/migrations/20261223200000_create_pricing_module_schema.sql`)

```sql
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
```

---

## 7. Anexo B — Consultas de Verificação com Resultados Esperados e Script Completo de Rollback (`docs/precificacao/07-fase3-rollback-e-verificacao.sql`)

```sql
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
```

---

**Status:** Fase 3 + Fase 3.1 concluídas, testadas em PostgreSQL 16.6 real, commitadas e enviadas na branch `feat/aba-precificacao` (sem `package-lock.json`). Aguardando revisão final das correções, confirmação de backup para aplicação separada da migration e aprovação explícita antes da **Fase 4 (Interface)**.
