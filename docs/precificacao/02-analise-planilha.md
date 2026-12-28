# Análise da planilha “Precificação Canais Digitais”

Planilha lida em 23/12/2026: **23 12 2026 Cópia de Precificação Canais
Digitais - Compartilhado Edit.** — 7 abas, 239 fórmulas extraídas.
Cada aba tem 3 colunas de cenário (C, F, I) com o mesmo custo e preços/taxas
diferentes — são simulações lado a lado, não produtos diferentes.

## Descoberta principal: são 2 motores de cálculo, não 7

As 7 categorias usam só **duas estruturas de fórmula**. O que muda entre
categorias da mesma família são os parâmetros (alíquotas). Isso simplifica
muito o ERP: 2 funções de cálculo + 7 perfis configuráveis.

### Família A — “TTD 478”
Abas: **Dropshipping, Nacional Revenda, Simples Nacional, Importado por
terceiro**

Entrada (compra):
```
preço_com_ipi   = custo × (1 + ipi_entrada%)
icms_entrada_rs = custo × icms_entrada%
pis_entrada_rs  = (custo − icms_entrada_rs) × 9,25%
custo_com_credito = preço_com_ipi − icms_entrada_rs − pis_entrada_rs
```

Venda:
```
icms_venda_rs   = preço × icms_venda%
pis_venda_rs    = (preço − icms_venda_rs) × 9,25%
icms_efetivo_rs = icms_venda_rs × (1 − crédito_presumido%)
difal_rs        = preço × difal_média%
imposto_venda   = pis_venda_rs + icms_efetivo_rs + difal_rs + icms_entrada_rs

receita_líquida = preço − imposto_venda − preço × taxa_marketplace%
                  − frete + retorno_ml
margem_rs       = receita_líquida − custo_com_credito
margem_%        = margem_rs ÷ receita_líquida
```

### Família B — “CS”
Abas: **CS Fabricado Sem PPB, CS importado, Painel Solar Importado**

Aqui o custo já entra líquido (“Custo c/ crédito” no fabricado) e o IPI é
de **saída**:
```
venda_sem_ipi = preço × (1 − ipi_saída%)
icms_rs       = venda_sem_ipi × icms%
pis_rs        = (venda_sem_ipi − icms_rs) × 9,25%

imposto = icms_rs + pis_rs + difal_rs            (CS Fabricado)
imposto = pis_rs + (icms_rs − venda_sem_ipi × crédito_presumido%)
                                                 (CS importado / Painel Solar)

receita_líquida = venda_sem_ipi − imposto − preço × taxa_marketplace%
                  − frete + retorno_ml
margem_rs       = receita_líquida − custo
margem_%        = margem_rs ÷ receita_líquida
```

Note que a taxa do marketplace incide sobre o **preço cheio**, enquanto os
impostos incidem sobre a venda sem IPI.

## Parâmetros de cada categoria (valores atuais da planilha)

| Categoria | Família | ICMS entrada | ICMS venda | Crédito presumido | Difal média | IPI |
|---|---|---|---|---|---|---|
| Dropshipping | TTD 478 | 4% | 4% | 75% do ICMS | 15,5% | entrada, por SKU |
| Nacional Revenda | TTD 478 | 12% | 9,5% | 77,38% do ICMS | 10% | entrada, por SKU |
| Simples Nacional | TTD 478 | 0% | 9,5% | 77,38% do ICMS | 10% | entrada, por SKU |
| Importado por terceiro | TTD 478 | 4% | 9,5% | 77,38% do ICMS | 10% | entrada, por SKU |
| CS Fabricado Sem PPB | CS | — (custo já c/ crédito) | 9,5% | não tem | 10% | saída, por SKU |
| CS importado | CS | — | 4% | 3 pontos % sobre a base | não tem | saída, por SKU |
| Painel Solar Importado | CS | — | 0% | 0% | não tem | saída, por SKU |

PIS/COFINS é 9,25% em todas, na entrada e na venda. Taxa ML nos cenários:
11,5% e 16,5% (clássico × premium), variando na terceira coluna de testes.

**Atenção ao IPI:** na família TTD ele é o IPI da **compra** (entrada); na
família CS é o IPI da **venda** (saída). O campo “IPI do SKU” no ERP precisa
mudar de significado conforme a categoria — e, vindo do Protheus, é preciso
saber qual dos dois ele fornece. O mesmo vale para o custo: na família TTD
é o custo de compra antes dos créditos; no CS Fabricado já é o custo com
crédito.

## Margem % é sobre a receita líquida, não sobre o preço

Em todas as abas: `margem_% = margem_rs ÷ receita_líquida`. É uma definição
legítima, mas diferente da usual (sobre o preço de venda): 45% nessa
planilha equivale a uma margem bem menor sobre o preço. No ERP, manter a
definição da planilha como principal e, se quiser, mostrar a margem sobre o
preço ao lado para não confundir.

## Fórmula reversa (margem desejada → preço)

Como a margem % é sobre a receita líquida, o caminho é em dois passos.
Verificado contra os valores da planilha (bate no centavo):

```
receita_necessária = custo_com_credito ÷ (1 − margem_desejada%)

Família TTD:
  k = (1 − icms_venda%) × 9,25% + icms_venda% × (1 − crédito_presumido%)
      + difal_média%
  preço = (receita_necessária + icms_entrada_rs + frete − retorno_ml)
          ÷ (1 − k − taxa_marketplace%)

Família CS:
  k = icms% + (1 − icms%) × 9,25% + difal%          (fabricado)
  k = (1 − icms%) × 9,25% + (icms% − crédito_presumido%)   (importado/painel)
  preço = (receita_necessária + frete − retorno_ml)
          ÷ ((1 − ipi_saída%) × (1 − k) − taxa_marketplace%)
```

Exemplos conferidos: Nacional Revenda com margem de 45,06% → preço
R$ 164,90; CS importado com 45,06% → R$ 48,80; CS Fabricado com 9,54% →
R$ 322,37. Depois de arredondar o preço (ex.: ,90), recalcular a margem
real. Se o denominador ficar ≤ 0, a margem desejada é impossível naquela
categoria/taxa — o ERP deve avisar.

## Pontos para confirmar antes de implementar

1. **ICMS de entrada se cancela (família TTD).** Ele é subtraído no custo
   com crédito e somado de volta no imposto da venda. Resultado: na margem,
   o crédito de ICMS da compra não conta (só o de PIS/COFINS conta, e o
   ICMS de entrada só influencia a base do PIS). Se isso é intencional
   (regra do TTD 478), o ERP replica; se foi descuido da planilha, corrigir
   muda a margem de todas as categorias TTD. **Confirmar com quem fez a
   planilha / contador.**
2. **“Venda − IPI” usa `preço × (1 − ipi%)`**, não `preço ÷ (1 + ipi%)`.
   Com IPI de 9,75% a diferença é de ~0,9% do preço. Replicar a planilha ou
   corrigir — decidir conscientemente.
3. **Margem % explode quando a receita é negativa ou zero.** A própria
   planilha mostra 1.848,29% (CS Fabricado, coluna I), −305,80% (Painel
   Solar, coluna I) e #DIV/0! (CS importado, coluna I). No ERP: receita
   ≤ 0 mostra alerta de prejuízo, não percentual.
4. **Erro de referência no Painel Solar:** a célula I11 calcula
   `=F9-(F5*F8)`, apontando para a coluna F em vez da I. Hoje dá zero dos
   dois jeitos, mas quebraria se as alíquotas mudassem.
5. **Só existe TAXA ML.** Não há taxa da Shopee, taxa fixa por item,
   embalagem, ads nem provisão de devolução nas fórmulas. Para a Shopee, o
   mesmo motor serve trocando a taxa % — mas se houver taxa fixa por item,
   ela precisa entrar como custo fixo em R$ (muda a fórmula reversa:
   soma no numerador).
6. **Difal é média estimada** (10% ou 15,5%), não o difal real por UF de
   destino. Para precificar, a média serve; para apurar margem de pedidos
   reais, o ideal é o valor efetivo.
7. **“Retorno ML”** é um valor manual em R$ somado à receita (em branco no
   Dropshipping = zero). No ERP vira campo opcional, padrão zero.
8. As terceiras colunas (I) são testes com preços fora da realidade —
   não usar como padrão de nada.

## Como isso entra no ERP

- 2 funções de cálculo (família TTD, família CS), cada uma nos dois
  sentidos (preço → margem, margem → preço).
- 7 perfis de categoria com os parâmetros da tabela acima, editáveis e com
  vigência (alíquota muda, histórico não pode mudar junto).
- Custo e IPI por SKU: manual no anúncio ou via Protheus (com de-para de
  códigos), com o rótulo do campo mudando conforme a família
  (IPI de entrada × saída; custo de compra × custo com crédito).
- Taxa do marketplace e frete vindos da API do anúncio; retorno ML manual.
- Arquivo de perfis pronto para importar: `erp-perfis-precificacao.json`.
