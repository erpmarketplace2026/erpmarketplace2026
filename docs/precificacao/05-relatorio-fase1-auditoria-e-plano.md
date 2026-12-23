# Relatório da Fase 1 — Auditoria do Projeto e Plano de Implementação (Módulo de Precificação e Margem de Contribuição)

- **Data da Auditoria:** 23/12/2026
- **Branch Ativa:** `feat/aba-precificacao`
- **Baseline da Suíte de Testes Existente:** `30 / 30` testes passando (100%)
- **Mutações Realizadas na Fase 1:** Zero (somente leitura; código, migrations e dependências intocados)
- **PDF Oficial Gerado:** `docs/precificacao/05-relatorio-fase1-auditoria-e-plano.pdf`

---

## 1. Stack, Arquitetura e Estrutura Atual do Projeto

### 1.1 Stack Tecnológica
- **Monorepo (npm workspaces):** raiz `crm-marketplaces-monorepo` contendo `apps/web` (aplicação principal), `apps/extension` (Extensão Chrome) e `packages/types` (`@crm/types`).
- **Frontend & Backend Web:** Next.js `14.2.3` (App Router, Server Components e Route Handlers REST em `apps/web/src/app/api/*`), React `18.3.1`, TypeScript `5.4.5` (`strict: true`), Tailwind CSS `3.4.3`, `lucide-react`, `recharts` e `zod`.
- **Banco de Dados & Autenticação:** Supabase (PostgreSQL + Auth SSR via `@supabase/ssr` + Realtime + Storage). Não há ORM (Prisma/Drizzle); utiliza `@supabase/supabase-js` direto com 25 migrations SQL em `supabase/migrations/`, views agregadas, triggers financeiros e RPCs em PL/pgSQL.
- **Multi-Tenancy, RBAC e Multi-Loja:**
  - Isolamento por `organization_id` (com fallback legado para `organization_id IS NULL AND user_id = auth.uid()`), centralizado em `applyTenantFilter()` (`apps/web/src/lib/mercadolivre/tenant-scope.ts`) e RLS via `public.get_current_user_org_id()`.
  - Autenticação server-side *fail-closed* em `apps/web/src/lib/auth/context.ts` (`getAuthContext` / `resolveUnifiedAuth`) e `apps/web/src/middleware.ts`, validando `user_profiles.status = 'active'` e papéis (`master_admin`, `admin`, `operator`, `finance`, `read_only`).
  - Suporte nativo multi-loja (`platform:seller_id`) filtrado globalmente via `StoreScopeBar` (`apps/web/src/lib/stores/store-scope.ts`).
- **Testes e Utilitários Existentes:**
  - 6 suítes automatizadas em `apps/web/src/lib/**/__tests__/*.test.ts` usando `node:test` + `node:assert/strict` (Node.js `v24.14.1` + `sucrase/register`), com 30/30 testes passando.
  - Parser nativo zero-dependência para planilhas `.xlsx`, `.csv` e `.tsv` implementado com `node:zlib` em `apps/web/src/lib/shopee/spreadsheet-parser.ts`.

### 1.2 Mapa de Pastas Relevantes
- `supabase/migrations/` — Schema PostgreSQL, triggers, views, RPCs e políticas RLS.
- `packages/types/src/index.ts` — Contratos compartilhados Web/Extensão (BI, Pesquisa de Mercado, Repricing legado).
- `apps/web/src/app/` — Páginas (`/dashboard`, `/catalogo`, `/produtos`, `/vendas/gestao-diaria`, `/inteligencia`, `/configuracoes`, `/admin/usuarios`) e endpoints `/api/*`.
- `apps/web/src/components/` — UI por domínio (`layout/`, `catalogo/`, `produtos/`, `vendas/`, `bi/`, `config/`, `stores/`, `shopee/`).
- `apps/web/src/lib/` — Lógica de negócio e integrações (`mercadolivre/`, `shopee/`, `catalogo/`, `erp/`, `services/`, `stores/`, `auth/`, `validators/`, `security/`).

---

## 2. Onde o Módulo de Precificação Entra

1. **Navegação Lateral (`Sidebar.tsx`):** entrada **"Precificação & Margem"** (`/precificacao`), entre *Cadastro Produtos, Kits e Fornecedores* (`/produtos`) e *Gestão de Vendas & Repasse* (`/vendas/gestao-diaria`), com 3 sub-abas integradas ao `StoreScopeBar`:
   - **Anúncios & Simulador** (lista ML + Shopee com semáforo, pendências explícitas, drawer de simulação nos dois sentidos, detalhamento linha a linha, comparativo ML × Shopee e histórico com snapshot);
   - **Perfis & Fórmulas** (7 perfis seed + novos perfis, versionamento imutável, editor seguro AST e pré-visualização lado a lado obrigatória);
   - **Vínculos de Código / De-Para** (fila de pendências, sugestões por SKU/EAN/título com confirmação manual e importação `.xlsx`/`.csv`).
2. **Feature Flag Desligável sem Deploy:** controlada no servidor (rotas e APIs) e no cliente via `organizations.settings.pricing_module_enabled` (nascendo `false`, alterável somente por `master_admin` / Super Admin sem deploy) + kill-switch opcional de ambiente `NEXT_PUBLIC_FEATURE_PRICING_DISABLED`.
3. **Convivência Pacífica:** não altera `ProfitMarginCalculator` (`pricingSimulator.ts`), não cria segunda integração OAuth/sync com ML/Shopee, **jamais escreve preços ou dados nos marketplaces** e prepara contrato isolado para futura integração com o **Protheus**.

---

## 3. Auditoria de Dados Hoje: Preço, Frete, Taxas, Promoções e SKU

### 3.1 Mercado Livre (`ml_families` → `ml_variations` → `ml_sale_options` + espelho `my_listings`)
- **ID, Loja e Tipo de Anúncio:** `ml_sale_options.item_id` (`MLB...`), `seller_id`, `listing_type_id` (`gold_special` Clássico / `gold_pro` Premium), `catalog_listing`. Completo.
- **SKU:** `ml_variations.sku` e `my_listings.raw_data->>'sku'` (vindo de `SELLER_SKU` / `SKU` / `seller_custom_field`). Completo.
- **Preço Atual e Promoções:** `ml_sale_options.base_price` (cheio), `promo_price` (promocional), `active_price` (`COALESCE(promo_price, base_price)`), consultados em `GET /items/{id}/sale_price?context=channel_marketplace`. *Atenção:* rateio de co-participação/subsídio do ML não existe no catálogo (apenas em pedidos vendidos); o campo `retorno_marketplace_rs` permite informar subsídio manual.
- **Taxa % e Taxa Fixa (R\$):** `ml_sale_options.sale_fee_amount` (total em R\$ cotado sobre `active_price`) e `sale_fee_pct` (em pontos percentuais `0..100`, ex.: `11.5`, `16.5`), vindos de `GET /sites/MLB/listing_prices`. **Lacuna 1:** `sale_fee_details.fixed_fee` não é persistido em coluna separada por `catalog-sync.ts`; deve ser derivado de `max(0, sale_fee_amount - active_price * (sale_fee_pct / 100))` e rotulado explicitamente como **estimativa derivada**.
- **Frete Vendedor vs Comprador:** `ml_sale_options.shipping_cost_amount` (R\$), `free_shipping`, `shipping_mode_label`, `shipping_logistic_type`. **Lacuna 2:** o valor em R\$ do frete pago pelo comprador não existe no anúncio (varia por CEP e só existe nos pedidos `ml_sales_orders`); no anúncio há a flag `free_shipping = false`.
- **Última Sincronização:** `ml_sale_options.last_synced_at`. Completo.

### 3.2 Shopee (`my_listings` com `platform = 'shopee'`)
- **ID e Loja:** `my_listings.external_id` (`{shop_id}.{item_id}`), `seller_id`, `store_name`. Completo.
- **SKU, Preço e Variações:** `my_listings.current_price`, `raw_data->>'sku'` e JSONB `my_listings.variations`. **Lacuna 3:** na importação por planilha, `variations` traz preço e SKU por variação; no sync via API V2 (`syncShopeeCatalogFromApi`), `variations` hoje fica `[]` (apenas item pai, sem `get_model_list`).
- **Taxa %, Taxa Fixa (R\$) e Frete Vendedor:** **Lacuna Crítica 4:** `persistShopeeListingsToMirror()` hoje grava `20%` fixo, `fixed_fee = 0` e `shipping_cost = 0`. A origem será tratada por regra configurável por loja Shopee (incluindo taxa fixa), rotulada como regra editável, usando a média histórica de `shopee_sales_orders` apenas como referência rotulada sem sobrescrever a regra em silêncio.
- **Última Sincronização:** `my_listings.updated_at`. Completo.

### 3.3 Produtos e Vínculos Existentes
- Coexistem `public.products` (legado BI) e `public.erp_products` + `public.erp_listing_links` (cadastro mestre ERP multi-tenant de Produtos Simples, Peças PPF e Kits BOM).
- `erp_products` será o centro do Produto Interno, estendido de forma 100% aditiva na Fase 3 com `pricing_product_costs` (1:1) e `pricing_code_links` (de-para Protheus / SKU ML / SKU Shopee).

---

## 4. Conferência Matemática dos 7 Casos Oficiais e Pontos da Seção 8

Todos os 7 casos da Seção 9 foram validados com desvio zero (`R$ 0,00` e `0,00 p.p.`):

| Caso | Família | Receita Líquida | Margem R\$ | Margem % |
|---|---|---:|---:|---:|
| Dropshipping | TTD 478 | R\$ 113,70 | R\$ 1,31 | 1,16% |
| Nacional Revenda | TTD 478 | R\$ 84,66 | R\$ 38,15 | 45,06% |
| Simples Nacional | TTD 478 | R\$ 172,98 | R\$ 33,82 | 19,55% |
| Importado por terceiro | TTD 478 | R\$ 461,09 | R\$ 69,33 | 15,04% |
| CS Fabricado Sem PPB | CS | R\$ 153,08 | R\$ 14,61 | 9,54% |
| CS importado | CS | R\$ 28,69 | R\$ 12,93 | 45,06% |
| Painel Solar Importado | CS | R\$ 1.098,01 | R\$ 166,65 | 15,18% |

**Pontos da Seção 8 preservados sem alteração:**
1. Na família TTD 478, `icms_entrada_rs` é subtraído em `custo_com_credito` e somado novamente em `imposto_venda`.
2. Na família CS, `venda_sem_ipi = preco * (1 - ipi_saida%)`; comissão incide sobre `preco` cheio e impostos sobre `venda_sem_ipi`.
3. Difal é média estimada por perfil.
4. Custos extras opcionais (embalagem, ads, devolução) ficam desligados/zerados nos perfis padrão.
5. Margem % principal é calculada sobre a **Receita Líquida** (`margem_rs / receita_liquida`), exibindo margem sobre o preço como secundária rotulada e bloqueando percentual quando `receita_liquida <= 0` (alerta de prejuízo).

---

## 5. Arquivos Previstos por Fase

- **Fase 2 (Motor Puro + AST + Seed + Testes):**
  - Criar em `apps/web/src/lib/pricing/`: `decimal.ts`, `types.ts`, `formula-ast.ts`, `seed-profiles.ts`, `cost-resolver.ts`, `listing-identity.ts`, `calculator.ts`, `index.ts` e `__tests__/pricing-engine.test.ts`.
  - Criar `scripts/run-tests.js` e adicionar script `"test"` em `package.json` e `apps/web/package.json` (sem tocar em `package-lock.json`).
- **Fase 3 (Modelo de Dados + Migration Aditiva/Reversível + APIs):**
  - Criar migration `supabase/migrations/*_create_pricing_module_schema.sql` (`pricing_formulas`, `pricing_formula_versions`, `pricing_profiles`, `pricing_profile_versions`, `pricing_product_costs`, `pricing_code_links`, `pricing_listing_overrides`, `pricing_marketplace_fee_rules`, `pricing_simulations`).
  - Criar `feature-flag.ts`, `protheus-contract.ts`, `pricing-repository.ts`, `validators/pricing.ts`, rotas `/api/pricing/*` e testes de versionamento/vínculos.
- **Fase 4 (Interface Atrás de Feature Flag):**
  - Criar `apps/web/src/app/precificacao/page.tsx` e componentes em `apps/web/src/components/precificacao/*`.
  - Alterar condicionalmente `Sidebar.tsx` e `ConfiguracoesDashboard.tsx`.
- **Fase 5 (Validação Conjunta e Ativação):**
  - Conferência final com casos reais da planilha, regressão completa e ativação controlada da flag.

---

## 6. Riscos e Mitigações

- **Escrita acidental em ML/Shopee:** bloqueada por arquitetura (zero endpoints/clientes de escrita no módulo; cotação de tarifa ML apenas `GET` read-only sob ação explícita do usuário).
- **Segurança do editor de fórmulas:** zero `eval`/`new Function`; parser AST próprio com whitelist, verificação DAG anti-ciclo, validação de unidades, limites de nós/tempo e solver numérico limitado.
- **Catálogos grandes (> 1.000 itens):** leitura paginada (`fetchAllSupabaseRows`) e motor O(1) em memória.
- **Zero regressão no ERP:** tabelas satélites 100% aditivas e feature flag server-side iniciando desligada.

---

## 7. Registro das Decisões Aprovadas pelo Usuário (Entrada para a Fase 2)

1. **Produto Interno:** Opção A — `erp_products` existente como centro, `pricing_product_costs` 1:1 e reaproveitamento de `erp_listing_links`.
2. **Granularidade:** cada opção precificável (MLB Clássico/Premium separados; variação Shopee quando existir) com agrupamento visual por família/SKU. Onde só houver item pai Shopee, listar item pai e marcar variação como pendência (sem alterar sync Shopee).
3. **Reverso com Mudança de Faixa:** tabela configurável como padrão, com estabilização iterativa e aviso. Botão "Cotar à API ML" apenas `GET` read-only acionado pelo usuário, com cache, origem/data e fallback local.
4. **Promoção e Shopee:** cálculo padrão pelo preço promocional ativo (com badge e alternância para preço cheio, mantendo retorno/subsídio manual). Shopee: regra configurável por loja (com taxa fixa) rotulada como regra editável; média histórica de pedidos apenas como referência rotulada.
5. **Feature Flag e RBAC:** por organização iniciando desligada, aplicada também no servidor (rota e APIs). Publicar perfil/fórmula e alternar flag restritos a `master_admin`; `finance` simula e cria rascunhos.
6. **Aritmética Decimal:** Opção A — `BigInt` em ponto fixo, zero dependências novas, escala e arredondamento documentados e testados, nenhum float binário em dinheiro/percentual.
