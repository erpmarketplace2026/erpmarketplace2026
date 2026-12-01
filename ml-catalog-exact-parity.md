# Reestruturação Anúncios & Catálogo — Paridade Exata 1:1 com Mercado Livre

## Goal
Reestruturar o motor de sincronização, banco de dados e interface de **Anúncios & Catálogo** para atingir fidelidade 1:1 com a Central de Vendedores do Mercado Livre (100% dos anúncios sem truncamento, opções Clássico + Premium completas, visitas 7d reais, vendas/conversão 7d exatas, nota/objetivos reais de `/performance`, coluna Experiência, selo `"Sem vídeo"`, `"Com preços de atacado"` e layout compacto para produtos de 1 variação).

## Tasks
- [x] **Task 1: Diagnóstico Forense na API Real (`SEG ONLINE`)** → Identificados os 7 gargalos (truncamento de 1.000 linhas no PostgREST, timeout em catálogo de 1.836 itens, erro HTTP 400 em `/items/visits/time_window` com múltiplos IDs, HTTP 404 no legado `/health`, tag `standard_price_by_quantity` e contagem de pedidos vs. unidades em 7d).
- [x] **Task 2: Migration SQL Aditiva (`20261201110000_ml_catalog_exact_parity.sql`)** → Adicionar colunas de paridade (`units_7d`, `units_30d`, `missing_video`, `experience_status`, `experience_color`, `experience_score`, `recommendation_button`), expandir status suportados e atualizar `sync_ml_catalog_hierarchy` com suporte a lotes (`p_cleanup_obsolete`) sem quebrar chamadas legadas.
- [x] **Task 3: Motor de Sincronização ML (`catalog-sync.ts` + `/api/my-listings/sync`)** → Implementar descoberta total via `search_type=scan` (1.836+ itens), agrupamento de lotes por `family_id`, visitas 7d individuais concorrentes, `/item/{id}/performance` e `/purchase_experience` cacheados por `user_product_id`, detecção de atacado via `standard_price_by_quantity` e pedidos pagos 7d (`sales_7d` = pedidos, `units_7d` = unidades).
- [x] **Task 4: Repositório Sem Truncamento (`mlCatalogRepository.ts` + `catalogo/page.tsx`)** → Paginar leituras do Supabase (`.range()`) para carregar 100% das famílias, variações e opções acima de 1.000 linhas.
- [x] **Task 5: UI Paridade Mercado Livre (`SyncMyListingsButton.tsx`, `MyListingsTable.tsx`, `CatalogoWorkspaceClient.tsx`)** → Barra de progresso em tempo real estilo Bling/Tiny, abas de status (*Todos, Ativos, Pausados, Pendentes para corrigir*), linha única compacta (Clássico + Premium empilhados) para famílias de 1 variação, família expansível para 2+ variações, selo `"Sem vídeo"`, `"Com preços de atacado"` e coluna `"Experiência"`.
- [x] **Task 6: Verificação & Testes** → Rodar `tsc --noEmit`, testes unitários `ml-catalog.test.ts` e validar sincronização real dos itens `MLB1223408552`, `MLB5930423604`, `MLB4931628445` e `MLB7229277902`.

## Done When
- [x] Todos os 1.836 anúncios da conta `SEG ONLINE` são carregados sem corte na Vercel nem no Supabase (`.range()`).
- [x] Família `#4463257461020088` exibe Clássico `#1223408552` (`R$ 159,60`, `411+` visitas, `10` vendas, qualidade `89`, `1 objetivo`, `Com preços de atacado`) + Premium `#5930423604` (`R$ 170,50`, `37` visitas, qualidade `89`).
- [x] Família `#749005687310866` exibe Clássico `#4931628445` (`R$ 7.500`, qualidade `67`, `3 objetivos`, `"Sem vídeo"`, `"Adicione preços de atacado"`) + Premium `#7229277902` (`R$ 8.000`, qualidade `67`).
- [x] TypeScript strict (`tsc --noEmit`), build de produção (`next build`) e suíte de testes passam sem erros.
