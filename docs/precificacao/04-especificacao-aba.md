# ERP — Aba de Precificação e Margem de Contribuição

Especificação preparada em 23/12/2026. A planilha de precificação foi lida
no mesmo dia: as fórmulas exatas por categoria estão em
`analise-planilha-precificacao-canais-digitais.md` e os parâmetros em
`erp-perfis-precificacao.json`. São 2 motores de cálculo (família TTD 478 e
família CS) e 7 perfis de categoria; a margem % da planilha é sobre a
receita líquida, não sobre o preço.

## Objetivo

Para cada anúncio (Mercado Livre / Shopee), usando os dados vindos da API
(preço, frete, taxas) + o custo cadastrado do produto + a categoria do
produto (revenda nacional, fabricado CS, importado por terceiros), calcular
nos dois sentidos:

1. **Preço → margem:** informo o preço de venda, o ERP mostra a margem de
   contribuição em R$ e %.
2. **Margem → preço:** informo a margem desejada (%), o ERP mostra o preço
   de venda necessário.

## Conceito

Margem de contribuição = o que sobra do preço depois de todos os custos
variáveis da venda. Não é lucro líquido: custos fixos (aluguel, salários,
ferramentas) ficam fora, são cobertos pela soma das margens.

```
MC (R$) = Preço
        − custo do produto
        − embalagem / kit
        − frete pago pelo vendedor
        − taxa fixa do marketplace
        − comissão do marketplace (% sobre o preço)
        − imposto sobre a venda (% — depende da categoria)
        − provisões variáveis (%): ads, devolução, perda/quebra

MC (%) = MC (R$) / Preço
```

## As duas fórmulas

Separando os custos em **fixos em R$** (não mudam com o preço) e
**percentuais** (incidem sobre o preço):

```
CustosFixosRS = custoProduto + embalagem + freteVendedor + taxaFixaMarketplace
Percentuais   = comissão% + imposto% + ads% + devolução% + perda%
```

**Sentido 1 — preço conhecido:**

```
MC_RS  = Preço − CustosFixosRS − (Preço × Percentuais)
MC_PCT = MC_RS / Preço
```

**Sentido 2 — margem desejada conhecida (fórmula reversa):**

```
Preço = CustosFixosRS / (1 − Percentuais − MC_desejada%)
```

Validação obrigatória: se `Percentuais + MC_desejada% >= 100%`, não existe
preço que feche a conta — o ERP deve avisar em vez de mostrar número absurdo.

Depois de calcular o preço reverso, arredondar para preço psicológico
(ex.: ,90) **e recalcular a margem com o preço arredondado**, mostrando a
margem real final.

## Exemplo numérico (para validar a implementação)

Custos fixos: produto R$ 40,00 + embalagem R$ 3,00 + frete do vendedor
R$ 15,00 + taxa fixa R$ 5,00 = **R$ 63,00**
Percentuais: comissão 14% + imposto 8% + ads 3% = **25%**

- Preço R$ 99,90 → MC = 99,90 − 63,00 − 24,98 = **R$ 11,93 (11,94%)**
- Margem desejada 20% → Preço = 63,00 / (1 − 0,25 − 0,20) = 63,00 / 0,55
  = R$ 114,55 → arredondando para **R$ 114,90**, a margem real fica
  **R$ 23,18 (20,17%)**

## Onde a categoria do produto entra

A categoria (revenda nacional / fabricado CS / importado por terceiros)
muda principalmente o **imposto sobre a venda** e a **composição do custo**:

- **Revenda nacional:** custo de aquisição (com ou sem crédito de imposto,
  conforme o regime) + frete de entrada rateado.
- **Fabricado CS:** produtos fabricados pela própria empresa, com fórmulas
  próprias de precificação na planilha (incluindo o tratamento do IPI).
- **Outras categorias:** existem além das três citadas; cada uma entra como
  um perfil próprio, com os componentes e bases de cálculo da planilha.
- **Importado por terceiros:** preço de compra já com os impostos da
  importação embutidos pelo distribuidor; em geral sem crédito a aproveitar.

Por isso a categoria deve ser um **perfil configurável** (quais componentes
entram, alíquotas, bases de cálculo), nunca um percentual fixo no código.
Quando a planilha chegar, cada categoria vira um perfil com as fórmulas
exatas dela.

## Custo e IPI por SKU — duas fontes

Custo e IPI são definidos **por produto (SKU)**, com duas fontes possíveis,
e o usuário escolhe na tela de precificação:

1. **Automática (futura):** sincronização via API do Protheus. O SKU dos
   anúncios e o código do produto no Protheus são **códigos diferentes**,
   então a ligação é feita por uma tabela de correspondência (de-para),
   descrita abaixo.
2. **Manual:** o usuário digita custo e IPI direto no anúncio que está
   precificando.

Regras para as duas conviverem sem bagunça:

- Cada valor guarda **origem** (manual / Protheus) e **data da última
  atualização**, exibidos na tela ao lado do campo.
- Valor manual tem prioridade e **nunca é sobrescrito em silêncio** pela
  sincronização: se o Protheus trouxer valor diferente, o ERP sinaliza a
  divergência e o usuário decide se aceita.
- Ao editar manualmente, oferecer duas saídas: usar **só nesta simulação**
  ou **salvar no cadastro do SKU** (valendo para os próximos anúncios).
- O IPI entra no cálculo do jeito que a fórmula da categoria definir na
  planilha (base de cálculo e se está embutido no preço ou destacado);
  esse comportamento é parâmetro do perfil da categoria, não do código.
- Anúncio sem custo/IPI definidos aparece como pendência, não como margem
  zero; custo muito antigo gera alerta de desatualização.

### Tabela de correspondência (de-para) de códigos

Como cada sistema usa um código, o produto interno do ERP é o centro, e
cada código externo aponta para ele:

```
Produto interno (ERP)
  ├── código no Protheus        → de onde vêm custo e IPI
  ├── SKU no Mercado Livre      → anúncio(s) vinculado(s)
  └── SKU na Shopee             → anúncio(s) vinculado(s)
```

Regras:

- Um produto interno pode ter vários anúncios (ML + Shopee, anúncios
  duplicados), mas cada SKU de marketplace aponta para **um** produto.
- Tela de vínculos com fila de pendências: anúncio sem produto vinculado e
  produto do Protheus sem anúncio aparecem para resolver, não somem.
- O ERP pode **sugerir** o vínculo (código parecido, EAN igual, nome
  semelhante), mas quem confirma é o usuário — vínculo errado significa
  custo e margem errados em silêncio.
- Importação em massa da correspondência por planilha (SKU marketplace ×
  código Protheus), para não vincular um a um na mão.
- Enquanto o anúncio não estiver vinculado, a precificação funciona com
  custo/IPI manuais; o vínculo só é obrigatório para a fonte automática.

## Armadilhas que o cálculo precisa tratar

1. **Taxa e frete mudam com o preço.** No Mercado Livre, custo fixo por item
   e custo de frete grátis do vendedor dependem da faixa de preço; na Shopee
   há taxa fixa por item e comissões que variam por categoria/campanha.
   No cálculo reverso, o preço calculado pode cair em outra faixa e mudar
   a taxa/frete usados. Solução: calcular, verificar a faixa do preço
   resultante e recalcular até estabilizar (ou testar as faixas vizinhas e
   ficar com o menor preço que atinge a margem).
2. **Base da comissão.** Confirmar se a comissão incide só sobre o preço do
   produto ou também sobre o frete cobrado do comprador, por marketplace.
3. **Tipo de anúncio.** Clássico × Premium no ML mudam a comissão
   (parcelamento sem juros embutido). Usar a taxa real do anúncio vinda da
   API, não uma tabela genérica.
4. **Promoções e cupons.** Preço que o comprador paga ≠ preço que o vendedor
   recebe quando há desconto/cashback rateado. Simular sobre o valor que o
   vendedor efetivamente recebe.
5. **Dados da API são foto do momento.** Salvar junto da simulação a data e
   os valores de taxa/frete usados (snapshot), para a margem histórica não
   mudar quando a tabela do marketplace mudar.
6. **Custo do produto precisa estar cadastrado por SKU.** Sem custo, não há
   margem: a aba deve listar anúncios sem custo vinculado como pendência,
   não como margem zero.
7. **Nunca alterar preço do anúncio automaticamente.** A simulação sugere;
   aplicar o novo preço é ação separada, com confirmação.

## Modelo de dados sugerido

- **produtos** (SKU, código no Protheus, nome, custo, IPI %, origem do
  custo/IPI — manual ou Protheus —, data da atualização, embalagem,
  categoria/perfil)
- **perfis_precificacao** (nome da categoria, alíquota imposto venda,
  provisões padrão: ads%, devolução%, perda%)
- **vinculos_codigos** (produto interno, origem — Protheus/ML/Shopee —,
  código externo, confirmado por quem e quando)
- **anuncios** (marketplace, id externo, produto vinculado, preço atual,
  comissão %, taxa fixa, frete vendedor, frete comprador, tipo de anúncio,
  data da última sincronização)
- **simulacoes** (anúncio, modo preço→margem ou margem→preço, valores de
  entrada, snapshot das taxas, resultado, data)

## Tela sugerida

- Lista de anúncios com preço atual, MC atual (R$ e %) e semáforo
  (ex.: vermelho < 10%, amarelo 10–20%, verde > 20% — limites configuráveis).
- Ao abrir um anúncio: campos editáveis (custo, IPI, categoria, frete,
  taxas, provisões) com a origem de cada valor (manual/Protheus/API do
  marketplace), alternância entre os dois modos de cálculo e o detalhamento
  linha a linha de para onde vai cada real do preço.
- Comparativo do mesmo SKU no ML × Shopee lado a lado.

## Prompt pronto para o Antigravity

> Implemente a aba de Precificação do ERP conforme esta especificação.
> Crie um motor de cálculo isolado (função pura, sem acesso a banco ou API)
> que receba: preço ou margem desejada, custos fixos em R$ (produto,
> embalagem, frete do vendedor, taxa fixa) e percentuais (comissão, imposto
> do perfil/categoria, ads, devolução, perda), e devolva o detalhamento
> completo. No modo margem→preço use Preço = CustosFixos / (1 − Percentuais
> − MargemDesejada), valide o denominador > 0, arredonde para ,90 e
> recalcule a margem real. Trate a mudança de faixa de taxa fixa/frete
> conforme o preço recalculando até estabilizar. Nenhuma alíquota ou taxa
> pode ficar fixa no código: tudo vem dos perfis de precificação e dos dados
> do anúncio sincronizados via API, com snapshot salvo em cada simulação.
> Inclua testes automatizados com este caso: custos fixos R$ 63,00,
> percentuais 25% → preço R$ 99,90 resulta MC de R$ 11,93 (11,94%); margem
> desejada de 20% resulta preço R$ 114,90 com MC real de 20,17%.
> Custo e IPI são por SKU, com duas fontes: sincronização futura via API do
> Protheus e edição manual no anúncio; valor manual nunca é sobrescrito em
> silêncio pela sincronização, divergências são sinalizadas, e cada valor
> exibe origem e data de atualização. SKU do marketplace e código do
> Protheus são diferentes: crie a tabela de correspondência (de-para) com
> produto interno no centro, fila de vínculos pendentes, sugestão de
> vínculo com confirmação manual e importação em massa por planilha.
> A simulação nunca altera o preço do
> anúncio sem confirmação explícita.
