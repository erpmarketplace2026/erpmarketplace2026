# Relatório de Conclusão — Fase 2 (Motor de Cálculo Puro, Parser AST Seguro, Seed dos 7 Perfis e Testes)

- **Data da Conclusão:** 23/12/2026
- **Branch Ativa:** `feat/aba-precificacao`
- **Escopo Executado:** Exclusivamente Fase 2 (100% isolada e pura; zero migrations, zero rotas de API, zero telas de UI, zero dependências novas e zero alterações no sync ML/Shopee)
- **Suíte Completa de Testes:** `42 / 42` passando (`30` pré-existentes + `12` novas suítes do módulo de precificação)
- **Typecheck (`@crm/types` e `@crm/web`):** `0` erros

---

## 1. Arquivos Criados e Alterados na Fase 2

### 1.1 Arquivos Criados

| Arquivo | Responsabilidade |
|---|---|
| `apps/web/src/lib/pricing/decimal.ts` | Aritmética decimal imutável em ponto fixo sobre `BigInt` (escala `10^12`, zero `float` binário IEEE-754), 5 modos explícitos de arredondamento (`HALF_UP`, `HALF_EVEN`, `FLOOR`, `CEIL`, `TRUNC`), arredondamento psicológico (`,90` / `,99`), serialização `toJSON()` segura e formatação `pt-BR`. |
| `apps/web/src/lib/pricing/types.ts` | Contratos tipados puros do motor: perfis fiscais, versões de fórmula, unidades (`BRL`, `RATIO`, `SCALAR`), rastreabilidade de origem (`ValueOrigin` + `SourcedValue`), regras de faixa de marketplace, avisos, pendências e snapshots imutáveis. |
| `apps/web/src/lib/pricing/formula-ast.ts` | Tokenizer, parser recursivo descendente (AST, sem `eval` ou `new Function`), validador estático (whitelist de variáveis/funções, detecção de ciclo DAG, coerência de unidades e divisão por zero) e solver numérico reverso determinístico em `BigInt`. |
| `apps/web/src/lib/pricing/seed-profiles.ts` | Os 7 perfis oficiais de `03-perfis-precificacao.json`, as 3 fórmulas AST padrão versionáveis (`ttd_478`, `cs_fabricado`, `cs_importado`), helpers imutáveis de nova versão/duplicação e templates configuráveis de faixas ML/Shopee. |
| `apps/web/src/lib/pricing/cost-resolver.ts` | Resolvedor puro de precedência de Custo e IPI para produto simples (`simple`), peça PPF (`ppf_piece`) e kit/composição (`kit` BOM), incluindo proteção de valor manual contra sobrescrita silenciosa pelo Protheus. |
| `apps/web/src/lib/pricing/listing-identity.ts` | Identidade canônica estável do anúncio (`platform:sellerId:itemId:variationId`), deduplicação `ml_sale_options` × `my_listings`, pendência de variação Shopee pai-apenas, seletor preço promocional ativo ↔ preço cheio, regra editável Shopee com referência histórica separada e derivação da taxa fixa ML rotulada como estimativa. |
| `apps/web/src/lib/pricing/calculator.ts` | Motor puro bidirecional (`calculatePriceToMargin` e `calculateMarginToPrice`), estabilização iterativa de mudança de faixa (com resolução de oscilação na fronteira), recálculo pós-arredondamento psicológico e snapshots históricos imutáveis. |
| `apps/web/src/lib/pricing/index.ts` | Ponto único de exportação pública do motor puro. |
| `apps/web/src/lib/pricing/__tests__/pricing-engine.test.ts` | Suíte completa de testes unitários da Fase 2 (12 blocos cobrindo os 7 casos reais da planilha nos dois sentidos, AST, solver, segurança, faixas, kits, identidade e promoções). |
| `scripts/run-tests.js` | Runner unificado zero-dependência (`node:test` + `sucrase/register` já existente + resolução dos aliases `@/*` e `@crm/types`) para executar todas as suítes do monorepo. |
| `docs/precificacao/05-relatorio-fase1-auditoria-e-plano.md` e `.pdf` | Relatório oficial aprovado da Fase 1 em Markdown e PDF. |

### 1.2 Arquivos Alterados
Somente `package.json` e `apps/web/package.json` foram editados para registrar o script `"test"`:
- `package.json` (`+1` linha: `"test": "node scripts/run-tests.js"`)
- `apps/web/package.json` (`+2 / -1` linhas: `"test": "node ../../scripts/run-tests.js"`)

---

## 2. Estado do Repositório (`git status`, `git diff --stat` e `package-lock.json`)

### 2.1 Saída Exata de `git status --short`
```text
 M apps/web/package.json
 M package-lock.json
 M package.json
?? apps/web/src/lib/pricing/
?? docs/precificacao/05-relatorio-fase1-auditoria-e-plano.md
?? docs/precificacao/05-relatorio-fase1-auditoria-e-plano.pdf
?? docs/precificacao/06-relatorio-conclusao-fase2.md
?? docs/precificacao/06-relatorio-conclusao-fase2.pdf
?? scripts/run-tests.js
```

### 2.2 Saída Exata de `git diff --stat`
```text
 apps/web/package.json | 3 ++-
 package.json          | 1 +
 2 files changed, 3 insertions(+), 1 deletion(-)
```

### 2.3 Diff Completo dos Arquivos Rastreados Alterados
```diff
diff --git a/apps/web/package.json b/apps/web/package.json
index 23a0faa..5488c13 100644
--- a/apps/web/package.json
+++ b/apps/web/package.json
@@ -6,7 +6,8 @@
     "dev": "next dev",
     "build": "next build",
     "start": "next start",
-    "lint": "next lint"
+    "lint": "next lint",
+    "test": "node ../../scripts/run-tests.js"
   },

diff --git a/package.json b/package.json
index 17de1dc..a79bceb 100644
--- a/package.json
+++ b/package.json
@@ -10,6 +10,7 @@
     "dev": "npm --workspace=@crm/web run dev",
     "build": "npm --workspace=@crm/web run build",
     "lint": "npm --workspace=@crm/web run lint",
+    "test": "node scripts/run-tests.js",
     "typecheck": "tsc --noEmit -p packages/types/tsconfig.json",
     "pack:extension": "node scripts/pack-extension.js"
   },
```

### 2.4 Confirmação sobre `package-lock.json`
- **Confirmado:** a modificação pré-existente de fim de linha (LF/CRLF) no arquivo `package-lock.json` **não foi incluída (nenhum `git add`/stage ou edição), não teve nenhuma dependência alterada (`0` linhas em `git diff --stat`) e não foi descartada (`git checkout`/`restore` não executado)**. Nenhuma execução de `npm install` foi realizada.

---

## 3. Resultado Completo dos Testes (`42 / 42` Passando)

Comando executado: `npm test` (`TEST_EXIT: 0`, tempo total `~3,35s`).

### 3.1 Suíte Pré-Existente do ERP (`30 / 30` passando — Zero Regressão)
1. `dimensionToMeters converts mm and cm accurately` (PPF/ERP)
2. `calculatePpfConsumption computes proportional area cost and bobina linear meters with waste margin` (PPF/ERP)
3. `calculatePpfConsumption supports mm units and linear cut mode` (PPF/ERP)
4. `buildEnrichedErpProducts aggregates Kit BOM cost, weight, cost breakdown, and PPF roll meters` (PPF/ERP)
5. `detectHasWholesale identifies User Products wholesale tag standard_price_by_quantity` (Catálogo ML)
6. `normalizeCatalogHierarchy aligns mlbs_list 1:1 with sorted sale options and embeds extended parity fields` (Catálogo ML)
7. `buildHierarchyFromNormalizedTables aggregates stock only from Level 2, marks isSingleVariation and reads mlbs_list fallback` (Catálogo ML)
8. `fetchItemsMultigetDetailed falls back to GET /items/{id} when multiget returns 403 ResourceDeprecated and separates closed vs failed IDs` (Catálogo ML)
9. `venda real #2000016233183319 (Israel R$ 63,00): abate frete pago pelo comprador e neutraliza juros do comprador` (Conciliação ML)
10. `juros de parcelamento do comprador maiores que a comissão (Augusto R$ 140,83) não inflam comissão nem geram falso estorno` (Conciliação ML)
11. `carrinho multi-item (Pack #2000015487297721): rateia frete único de R$ 16,40 sem criar falso estorno no 2º item` (Conciliação ML)
12. `venda sem pack com frete do comprador embutido no mesmo pagamento (Ítalo R$ 74,95 + R$ 34,99 frete): não duplica crédito` (Conciliação ML)
13. `apuração financeira soma estorno promocional ML e zera vendas canceladas/devolvidas` (Vendas ML)
14. `análise Por Dia do Envio (shipping_date) agrupa vendas compradas na sexta e enviadas na segunda pelo dia real do envio` (Vendas ML)
15. `extractShipmentDatesAndLogistics resolve cascata ML (x-format-new + classic status_history + timeline)` (Vendas ML)
16. `normalizeSyncIsoRange recua 14 dias automaticamente no modo shipping_date` (Vendas ML)
17. `splitIsoRangeIntoMonthlyWindows fatia ano completo em janelas mensais ordenadas da mais recente para a mais antiga` (Vendas ML)
18. `normalizeManualShippedAtInput fixa meio-dia de Brasília (-03:00) para evitar deslocamento de dia` (Vendas ML)
19. `data de envio definida manualmente entra na métrica e informa valor obtido exato no dia específico de envio` (Vendas ML)
20. `filtros pré-definidos por Mês, Ano e Todas as Vendas cobrem o período calendário completo` (Vendas ML)
21. `filtros separados de devoluções/cancelamentos e ranking por MLB calculam % exata sobre vendas do item` (Vendas ML)
22. `API ML x-format-new (/shipments/{id}/history) captura dropped_off/picked_up antes da saída do Hub` (Vendas ML)
23. `Opção 1A: modo Por Dia do Envio com includePendingShipments exibe vendas enviadas + aguardando envio` (Vendas ML)
24. `parseMlWebhookTarget reconhece notificações de vendas orders_v2, envios shipments e estoque items` (Webhooks ML)
25. `parseMlWebhookTarget ignora tópicos não relacionados ou resources malformados com segurança` (Webhooks ML)
26. `verifyMlWebhookSecret e verifyMlApplicationId validam autenticidade da origem` (Webhooks ML)
27. `Isolamento estrito de pedidos entre Loja ML 1, Loja ML 2, Loja Shopee e Todas Agrupadas` (Multi-Loja / Shopee)
28. `Catálogo não mistura anúncios com mesmo título/SKU quando pertencem a lojas diferentes` (Multi-Loja / Shopee)
29. `Parser de planilhas Shopee (.csv PT-BR), moedas, datas e código oficial de venda` (Multi-Loja / Shopee)
30. `Assinatura oficial HMAC-SHA256 Shopee Open Platform V2 e consolidação financeira` (Multi-Loja / Shopee)

### 3.2 Nova Suíte do Motor de Precificação (`12 / 12` blocos passando em `pricing-engine.test.ts`)
31. `Seção 9: motor reproduz exatamente os 7 casos reais da planilha no sentido Preço → Margem` (Dropshipping, Nacional Revenda, Simples Nacional, Importado por terceiro, CS Fabricado Sem PPB, CS importado e Painel Solar Importado com desvio `<= R$ 0,01` e `<= 0,01 p.p.`).
32. `Seção 9: cálculo reverso (Margem → Preço) reproduz Nacional Revenda (164,90), CS importado (48,80), CS Fabricado (322,37) e round-trip exato nos 7 perfis`.
33. `Decimal BigInt elimina erro de float binário (0.1 + 0.2 === 0.3) e aplica modos de arredondamento e formatação pt-BR` (`HALF_UP`, `HALF_EVEN`, `FLOOR`, `CEIL`, `TRUNC`, `,90` e erro de divisão por zero).
34. `Fórmulas AST seed reproduzem 1:1 os 7 casos oficiais e o solver numérico reverso converge sem fórmula analítica`.
35. `Solver reverso trata fórmulas customizadas com condicional if() descontínua e avisa sobre fórmulas não-monotônicas`.
36. `Parser AST bloqueia código malicioso, sintaxe inválida, variável desconhecida, ciclo DAG, divisão por zero e mistura de unidades` (`eval`, `process`, `constructor`, `__proto__`, `globalThis`, `Function`).
37. `Cálculo reverso detecta mudança de faixa no ML (< R$ 79 com taxa fixa R$ 6 -> >= R$ 79 com frete grátis) e recalcula até estabilizar`.
38. `Cálculo reverso resolve oscilação de fronteira entre faixas vizinhas sem entrar em loop infinito` (convergência determinística no piso `R$ 79,00`).
39. `Validações críticas: margem impossível, receita líquida <= 0 (sem % explosivo/#DIV/0!) e custo/IPI ausentes como pendência`.
40. `Publicar nova versão de um perfil ou duplicar perfil não altera simulações salvas na versão anterior`.
41. `Precedência de custo e IPI: produto simples, peça PPF, kit BOM ponderado e proteção de valor manual contra sobrescrita Protheus`.
42. `Identidade externa estável deduplica ml_sale_options vs my_listings, marca variação Shopee pai-apenas como pendente e deriva taxa fixa ML em preço promocional`.

---

## 4. Typecheck e Lint

| Verificação | Comando | Status e Observação |
|---|---|---|
| **Typecheck Pacote `@crm/types`** | `npm run typecheck` | ✅ **Aprovado (`0` erros, exit code `0`)** |
| **Typecheck Aplicação `@crm/web`** | `npx tsc --noEmit -p apps/web/tsconfig.json` | ✅ **Aprovado (`0` erros, exit code `0`)** |
| **Linter Next.js** | `npm run lint` (`next lint`) | ⚠️ **Estado pré-existente do projeto:** o repositório não possui `.eslintrc*` configurado na raiz de `apps/web`, fazendo `next lint` solicitar configuração interativa inicial (`How would you like to configure ESLint?`). Nenhum `.eslintrc` ou pacote foi criado/instalado para respeitar a proibição de alterações fora de escopo. |

---

## 5. Como Ficou o Solver do Sentido Reverso (`Margem → Preço`) para Fórmula Customizada

Implementado em `apps/web/src/lib/pricing/formula-ast.ts` (`solveCustomFormulaReversePrice`) e integrado ao estabilizador de faixas em `calculator.ts`:

1. **Contrato Obrigatório de Entradas e Saídas da Fórmula:**
   - **Entradas whitelisted:** `custo`, `preco`, `taxa_fixa_rs` (`taxa_fixa`), `frete_vendedor` (`frete`), `retorno_marketplace_rs` (`retorno`) em `BRL`; `ipi_entrada`, `ipi_saida`, `taxa_marketplace`, `pis_cofins` (`pis_cofins_entrada` / `pis_cofins_venda`), `icms_entrada`, `icms_venda` (`icms`), `credito_presumido`, `difal_media` em `RATIO` (`0..1`), além de parâmetros customizados tipados do perfil.
   - **5 Saídas Obrigatórias (`outputs`):** toda fórmula vincula explicitamente `custo_base` (`BRL`), `imposto_venda` (`BRL`), `receita_liquida` (`BRL`), `margem_rs` (`BRL`) e `margem_pct` (`RATIO`). O validador estático bloqueia publicação caso qualquer uma das 5 saídas falte ou tenha unidade incoerente.
2. **Dupla Estratégia de Resolução (`Analítica Verificada` → `Solver Numérico Seguro em BigInt`):**
   - **Passo 1 (Expressão reversa opcional):** se a versão da fórmula trouxer `reversePriceExpression`, o motor avalia a expressão com `margem_desejada` e **valida o preço obtido no sentido direto** (`receita_liquida(p) > 0` e `|margem_real - margem_desejada| <= 0,01 p.p.`). Se bater, retorna imediatamente (`solverMethod: "analytical"`).
   - **Passo 2 (Solver numérico híbrido Secante Salvaguardada + Bisseção):** quando o usuário cria ou edita uma fórmula sem expressão reversa (ou com funções `if`, `min`, `max`, `round`), o solver busca a raiz de:
     `g(preco) = margem_rs(preco) - margem_desejada * receita_liquida(preco) = 0`, sujeito a `receita_liquida(preco) > 0`.
3. **Limites de Segurança e Tratamento Explícito de Limitações:**
   - **Domínio estrito:** `[R$ 0,01 .. R$ 10.000.000,00]`.
   - **Orçamento rígido anti-DoS:** máximo de **80 iterações** e **60ms** de tempo total (convergência em precisão de `R$ 0,000001`).
   - **Margem impossível:** se `margem_desejada >= 100%` ou nenhum preço até `R$ 10.000.000,00` gerar `receita_liquida > 0` com `g(preco) >= 0`, retorna `{ status: "impossible", reasonCode: "SOLVER_NO_FEASIBLE_PRICE" }` com mensagem clara em português.
   - **Fórmulas não-monotônicas:** a varredura inicial de grade verifica se `g(preco)` decresce ao aumentar o preço; se ocorrer, seleciona o menor preço viável e emite aviso explícito `CUSTOM_FORMULA_NON_MONOTONIC`.
   - **Saltos descontínuos (`if()`):** se uma condicional por faixa causar salto de margem na fronteira (`|margem_obtida - margem_desejada| > 0,02 p.p.`), retorna o menor preço que garante ao menos a margem desejada e emite aviso `CUSTOM_FORMULA_PIECEWISE_DISCONTINUITY`.

---

## 6. Precedência de Custo e IPI (Simples, Peça PPF e Kit/BOM)

Implementada em `apps/web/src/lib/pricing/cost-resolver.ts` (`resolveSkuCostAndIpi`):

### 6.1 Ordem Estrita das 5 Camadas de Precedência de Custo
1. **Override da Simulação (`simulation_override`):** valor digitado na tela com opção *"usar só nesta simulação"*.
2. **Custo de Precificação do Produto (`pricing_product_costs`):** registro 1:1 do produto interno. **Regra de ouro manual × Protheus:** valor com `costSource = "manual"` **jamais** é sobrescrito por sincronização futura do Protheus; se `pendingProtheusCost` divergir, o motor mantém o valor manual e emite o alerta `PROTHEUS_DIVERGENCE_PENDING`.
3. **Custo Calculado do Cadastro ERP (`erp_products × quantity_per_sale`):**
   - **Produto Simples (`product_type = "simple"`, `uses_ppf_roll = false`):** usa `computed_total_cost` (quando `> 0`) ou `manual_cost + extra_cost`.
   - **Peça PPF (`product_type = "ppf_piece"` ou `uses_ppf_roll = true`):** usa `computed_total_cost` calculado a partir do lote ativo PEPS da bobina + `extra_cost` (ou `ppf_calculated_cost + extra_cost`), nunca sobrepondo com `manual_cost` zerado.
   - **Kit / Composição BOM (`product_type = "kit"`):**
     - Com componentes (`kit_items.length > 0`): `soma(custo_unitario_componente * quantidade_no_kit) + kit.extra_cost` (ignorando `kit.manual_cost` residual para não duplicar, alinhado a `ppf-calculator.ts`). Se qualquer componente estiver sem custo (`null` ou `<= 0`), retorna pendência `KIT_COMPONENT_MISSING_COST`.
     - Sem componentes (`kit_items.length === 0`): se `manual_cost + extra_cost > 0`, utiliza esse valor com aviso `KIT_WITHOUT_BOM_USING_MANUAL_COST`; caso contrário, cai para pendência.
4. **Custo Manual no Nível do Anúncio (`pricing_listing_overrides`):** usado apenas enquanto o anúncio ainda não possui vínculo com `erp_products`.
5. **Ausente (`null` ou `<= 0`):** retorna `{ status: "pending", pendingReasons: ["MISSING_COST"] }` — nunca exibe anúncio sem custo como margem zero.

### 6.2 Contrato de IPI para Kits/BOM e Produtos
- `IPI = 0%` explícito é válido (isento/alíquota zero), mas `null`/`undefined` gera pendência `MISSING_IPI` (ou `KIT_COMPONENT_MISSING_IPI` se faltar em componente de kit sem override no pai).
- **Kits com override próprio de IPI** (na simulação ou em `pricing_product_costs` do SKU do kit): usa a alíquota definida no kit.
- **Kits sem override próprio (cálculo automático pelos componentes):**
  - Calcula o IPI total em R\$ dos componentes (`soma(custo_comp_i * qtd_i * ipi_comp_i)`) e divide pelo `custo_total_kit` (`soma_componentes + kit.extra_cost`), obtendo a alíquota efetiva exata (`origin: "erp_kit_weighted"`).
  - Na **Família TTD 478 (`ipiType = "entrada"`)**, isso reproduz ao centavo a soma dos IPIs pagos na compra dos itens do kit.
  - Na **Família CS (`ipiType = "saida"`)**, se os componentes possuírem alíquotas de IPI de saída distintas entre si, aplica a média ponderada e emite o aviso `KIT_MIXED_OUTPUT_IPI_NEEDS_REVIEW` para revisão fiscal do NCM do kit.

---

## 7. Desvios em Relação ao Plano Aprovado

- **Nenhum desvio funcional, matemático ou de escopo.**
- **Ajustes técnicos internos documentados:**
  1. Adicionado método `toJSON()` na classe `Decimal` (`decimal.ts`) para serializar automaticamente valores escalados `BigInt` como strings decimais canônicas ao salvar snapshots JSON/JSONB, evitando `TypeError: Do not know how to serialize a BigInt`.
  2. Mantido `apps/web` sem criação de `.eslintrc*` na Fase 2 para não introduzir configuração ou pacotes fora do escopo autorizado.

---

**Status:** Fase 2 encerrada e verificada. Aguardando aprovação explícita para iniciar a **Fase 3**.
