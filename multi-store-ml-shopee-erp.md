# Multi-Loja Real ERP (Mercado Livre Multi-Conta + Shopee V2 & CSV)

## Objetivo
Permitir cadastrar múltiplas lojas do Mercado Livre e da Shopee no padrão Tiny/Bling ERP, isolando rigorosamente anúncios, vendas, devoluções, dashboard e inteligência por loja selecionada, além da visão consolidada ("Todas Agrupadas"), **sem alterar nenhuma tabela, cálculo ou dado existente de `ml_sales_orders`**.

## Decisões Arquiteturais Confirmadas
1. **Shopee Híbrida (API V2 + Planilha):** OAuth 2.0 oficial Shopee Open Platform V2 (HMAC-SHA256 + Sync Read-Only de produtos, pedidos e escrow) + Importador nativo `.xlsx`/`.csv` dos relatórios oficiais da Central do Vendedor Shopee.
2. **Seletor Global Persistente (`StoreScopeBar`):** Barra de pílulas no topo (`Todas Agrupadas` + pílula dedicada por loja ML/Shopee), persistindo a última escolha em `localStorage`.
3. **Regras por Loja (Multi-CNPJ):** Estoque/Custo ERP compartilhado pelo SKU, com `default_tax_pct` e `default_seller_id` configuráveis individualmente em cada loja (`marketplace_integrations`), além de apelido amigável editável.
4. **Isolamento Total + Zero Regressão:** Identidade canônica por `platform:seller_id` (com compatibilidade retroativa por `store_name`), tabela dedicada `shopee_sales_orders` com trigger financeiro idêntico ao ML, e correção do sync de `my_listings` para nunca sobrescrever nem fechar anúncios de outras lojas.

## Tarefas e Verificação
1. **Migration SQL (`supabase/migrations/20261129170000_multi_store_ml_and_shopee_erp.sql`):** Adicionar `default_tax_pct`/`default_seller_id` em `marketplace_integrations`, `seller_id`/`integration_id`/`store_name` em `my_listings` e `erp_listing_links` (com backfill seguro), e criar `shopee_sales_orders` com trigger financeiro, índices e RLS.
2. **Gestão Multi-Conta & Shopee V2 + Importador (`apps/web/src/lib/shopee/*`, `/api/integrations/*`, `ConfiguracoesDashboard.tsx`):** Suportar múltiplas contas Shopee, renomear lojas, editar imposto/vendedor padrão por loja, OAuth/Sync Shopee V2 e upload `.xlsx`/`.csv` de pedidos e anúncios Shopee.
3. **Catálogo, Inteligência e ERP Links (`/api/my-listings/*`, `/catalogo`, `/inteligencia`, `/produtos`):** Sincronizar múltiplas contas ML e Shopee sem colisão em `my_listings`, filtrar `/catalogo`, `BiDashboard` e `LinkListingModal` por loja ou consolidado.
4. **Vendas, Devoluções e Dashboard Executivo (`/api/ml/sales/*`, `/vendas/gestao-diaria`, `/dashboard`):** Unificar leitura de `ml_sales_orders` (intacta) + `shopee_sales_orders`, filtrando KPIs, tabela operacional, fechamento diário, devoluções e contadores estritamente pela loja ativa ou todas agrupadas.
5. **Componente `StoreScopeBar` & Validação Final:** Integrar barra de lojas com persistência, adicionar testes unitários multi-loja/Shopee e validar `typecheck`, `lint`, `test` e `build`.
