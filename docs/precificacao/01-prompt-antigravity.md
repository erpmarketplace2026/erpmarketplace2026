# PROMPT — Aba de Precificação e Margem de Contribuição no ERP de Marketplaces

Você é um engenheiro de software sênior, especialista em ERPs para
marketplaces e nas APIs do Mercado Livre e da Shopee. Sua tarefa é
implementar um módulo novo de **Precificação e Margem de Contribuição**
neste ERP, que **já está em produção e funcionando** (sincroniza anúncios,
preços, fretes e taxas do Mercado Livre e da Shopee via API).

## 1. Regra de ouro: não quebrar o que funciona

1. Antes de escrever qualquer código, **audite o projeto**: stack, estrutura
   de pastas, banco de dados, ORM/migrations, autenticação, como os anúncios
   do ML/Shopee são sincronizados e onde ficam preço, frete, taxas e SKU.
   Reutilize os serviços, clientes de API, componentes de UI e padrões
   existentes. **Não crie uma segunda integração com ML/Shopee.**
2. Entregue primeiro um **plano de implementação** (arquivos que serão
   criados/alterados, migrations, riscos) e só implemente após minha
   aprovação. Implemente em fases pequenas, com testes passando em cada fase.
3. Mudanças **aditivas**: tabelas e colunas novas, sem alterar nem apagar
   tabelas/colunas existentes; migrations reversíveis; nenhum refactor fora
   do escopo; nenhuma troca de biblioteca sem justificativa aprovada.
4. O módulo nasce atrás de **feature flag** (desligável sem deploy) e em
   branch separada. Se algo falhar, o ERP atual continua operando igual.
5. **Nunca altere preço, anúncio ou qualquer dado no Mercado Livre/Shopee**
   a partir deste módulo. Precificação aqui é simulação e leitura. Aplicar
   preço no marketplace, se um dia existir, será outra tarefa, com
   confirmação explícita do usuário.
6. Rode a suíte de testes existente antes e depois; nenhum teste que
   passava pode quebrar. Se não houver testes, crie os do módulo novo sem
   mexer no comportamento do restante.

## 2. Objetivo do módulo

Para cada anúncio sincronizado (ML ou Shopee), o usuário seleciona um
**perfil de precificação** (categoria do produto) e o sistema calcula a
margem de contribuição nos dois sentidos:

- **Preço → margem:** dado o preço de venda, mostrar margem em R$ e %.
- **Margem → preço:** dada a margem desejada (%), mostrar o preço de venda
  necessário (com opção de arredondar para ,90 e recalcular a margem real).

Além disso, o usuário precisa poder **criar novos perfis, duplicar perfis,
editar parâmetros e criar/editar fórmulas** pela interface, sem programador
e sem deploy — com versionamento, validação e segurança (seção 6).

## 3. Dados de entrada

Do anúncio (reutilizar o que o ERP já sincroniza; se algum campo não
existir, mapear e me reportar antes de inventar fonte):

- marketplace, id do anúncio, SKU, título, preço atual, tipo de anúncio
  (ex.: clássico/premium no ML), taxa do marketplace (%), taxa fixa por
  item em R$ se houver, frete pago pelo vendedor (R$), frete do comprador,
  promoções/descontos vigentes, data/hora da última sincronização.
- Toda taxa/frete usado numa simulação deve guardar **snapshot com origem
  e data** (API ML, API Shopee, manual), porque tabelas de taxa mudam e o
  histórico não pode mudar junto. Se o dado estiver velho ou ausente,
  sinalizar na tela e permitir edição manual do valor na simulação.
- Atenção às particularidades de cada marketplace: no ML, taxa fixa e custo
  de frete do vendedor variam por faixa de preço e tipo de anúncio; na
  Shopee, comissão, taxa de transação/serviço e taxa fixa por item têm
  regras próprias. O cálculo reverso (margem → preço) deve verificar se o
  preço calculado muda a faixa de taxa/frete e, se mudar, recalcular até
  estabilizar, avisando o usuário. Nunca assuma alíquota de marketplace
  fixa no código: ela vem do anúncio/snapshot ou de tabela configurável.

Do produto/SKU:

- **Custo e IPI por SKU, com duas fontes:** (a) manual, digitado na tela do
  anúncio sendo precificado, com opção de usar só na simulação ou salvar no
  cadastro do produto; (b) futura integração via API do **Protheus**.
  Prepare a estrutura para a fonte Protheus (campo de origem, data de
  atualização, serviço de sincronização isolado), mas **não implemente a
  integração com o Protheus nesta tarefa**.
- O SKU do marketplace e o código do produto no Protheus são **códigos
  diferentes**: crie a tabela de correspondência (de-para) com o produto
  interno no centro (produto ↔ código Protheus, produto ↔ SKU ML,
  produto ↔ SKU Shopee), fila de vínculos pendentes, sugestão de vínculo
  (código parecido/EAN/nome) **com confirmação manual** e importação em
  massa por planilha. Sem vínculo, a precificação funciona com custo/IPI
  manuais.
- Valor manual nunca é sobrescrito em silêncio por sincronização: divergência
  é sinalizada e o usuário decide. Cada valor exibe origem e data.

## 4. Fórmulas oficiais (extraídas da planilha da empresa)

A margem % da empresa é calculada **sobre a receita líquida**, não sobre o
preço: `margem_% = margem_rs / receita_líquida`. Mantenha essa definição
como principal (pode exibir também a margem sobre o preço, rotulada).
PIS/COFINS = 9,25% em todos os perfis atuais. Replique as fórmulas
**exatamente como estão**, mesmo onde parecerem estranhas (ver seção 8).

### Família TTD 478 — Dropshipping, Nacional Revenda, Simples Nacional, Importado por terceiro

O custo é o de compra, antes dos créditos; o IPI é o de **entrada**.

```
icms_entrada_rs   = custo * icms_entrada%
pis_entrada_rs    = (custo - icms_entrada_rs) * pis_cofins%
custo_com_credito = custo * (1 + ipi_entrada%) - icms_entrada_rs - pis_entrada_rs

icms_venda_rs     = preco * icms_venda%
pis_venda_rs      = (preco - icms_venda_rs) * pis_cofins%
icms_efetivo_rs   = icms_venda_rs * (1 - credito_presumido%)
difal_rs          = preco * difal_media%
imposto_venda     = pis_venda_rs + icms_efetivo_rs + difal_rs + icms_entrada_rs

receita_liquida   = preco - imposto_venda - preco * taxa_marketplace%
                    - taxa_fixa_rs - frete_vendedor + retorno_marketplace_rs
margem_rs         = receita_liquida - custo_com_credito
margem_%          = margem_rs / receita_liquida
```

(`taxa_fixa_rs` não existe na planilha atual — entra como parâmetro opcional
com padrão 0, necessário para Shopee e faixas do ML. `retorno_marketplace_rs`
é o “Retorno ML” da planilha: valor manual em R$, padrão 0.)

### Família CS — CS Fabricado Sem PPB, CS importado, Painel Solar Importado

O custo já entra líquido (no fabricado, “custo com crédito”); o IPI é o de
**saída**. Impostos incidem sobre a venda sem IPI; a taxa do marketplace
incide sobre o preço cheio.

```
venda_sem_ipi   = preco * (1 - ipi_saida%)
icms_rs         = venda_sem_ipi * icms%
pis_rs          = (venda_sem_ipi - icms_rs) * pis_cofins%

CS Fabricado:   imposto = icms_rs + pis_rs + venda_sem_ipi * difal_media%
CS importado e
Painel Solar:   imposto = pis_rs + (icms_rs - venda_sem_ipi * credito_presumido_pp%)

receita_liquida = venda_sem_ipi - imposto - preco * taxa_marketplace%
                  - taxa_fixa_rs - frete_vendedor + retorno_marketplace_rs
margem_rs       = receita_liquida - custo
margem_%        = margem_rs / receita_liquida
```

### Perfis iniciais (seed, editáveis depois pela interface)

| Perfil | Família | ICMS entrada | ICMS venda | Crédito presumido | Difal média |
|---|---|---|---|---|---|
| Dropshipping | TTD 478 | 4% | 4% | 75% do ICMS de venda | 15,5% |
| Nacional Revenda | TTD 478 | 12% | 9,5% | 77,38% do ICMS de venda | 10% |
| Simples Nacional | TTD 478 | 0% | 9,5% | 77,38% do ICMS de venda | 10% |
| Importado por terceiro | TTD 478 | 4% | 9,5% | 77,38% do ICMS de venda | 10% |
| CS Fabricado Sem PPB | CS | — | 9,5% | não tem | 10% |
| CS importado | CS | — | 4% | 3 pontos % sobre a venda sem IPI | 0% |
| Painel Solar Importado | CS | — | 0% | 0 pontos % | 0% |

### Cálculo reverso (margem desejada → preço)

```
receita_necessaria = custo_base / (1 - margem_desejada%)
  (custo_base = custo_com_credito na família TTD; custo na família CS)

Família TTD:
  k = (1 - icms_venda%) * pis_cofins% + icms_venda% * (1 - credito_presumido%)
      + difal_media%
  preco = (receita_necessaria + icms_entrada_rs + taxa_fixa_rs
           + frete_vendedor - retorno_marketplace_rs)
          / (1 - k - taxa_marketplace%)

Família CS:
  k_fabricado = icms% + (1 - icms%) * pis_cofins% + difal_media%
  k_importado = (1 - icms%) * pis_cofins% + (icms% - credito_presumido_pp%)
  preco = (receita_necessaria + taxa_fixa_rs + frete_vendedor
           - retorno_marketplace_rs)
          / ((1 - ipi_saida%) * (1 - k) - taxa_marketplace%)
```

Validações: denominador ≤ 0 ou margem desejada ≥ 100% ⇒ mensagem clara de
que a margem é impossível naquele perfil/taxa, sem mostrar número absurdo.
Receita líquida ≤ 0 ⇒ alerta de prejuízo, sem percentual (a planilha chega
a mostrar 1.848% e #DIV/0! nesses casos; o ERP não deve repetir isso).
Após arredondar o preço, recalcular e exibir a margem real.

## 5. Arquitetura do cálculo

- Motor de cálculo **isolado e puro** (sem banco, sem API, sem UI): recebe
  perfil + entradas e devolve o detalhamento completo linha a linha
  (cada imposto, taxa, frete, receita, margem), para a tela mostrar “para
  onde vai cada real do preço” e para os testes cobrirem tudo.
- Dinheiro com aritmética decimal (nunca float binário para valores
  monetários); arredondamento só na exibição e no preço final sugerido,
  com regra explícita.
- Nenhuma alíquota, taxa ou percentual fixo no código: tudo vem do perfil,
  do anúncio/snapshot ou de entrada manual.

## 6. Perfis e fórmulas editáveis (requisito central)

O usuário precisa, pela interface e sem deploy:

1. **Criar novo perfil:** do zero, duplicando um existente ou a partir de
   uma família (TTD 478 / CS). Nome, descrição, parâmetros (alíquotas,
   difal, crédito presumido e seu tipo, tipo de custo, tipo de IPI —
   entrada ou saída) e vigência (data inicial/final).
2. **Editar perfil existente:** alterar parâmetros gera **nova versão** do
   perfil; simulações antigas continuam apontando para a versão que usaram.
   Nada de editar o passado em silêncio.
3. **Criar/editar fórmula:** editor de fórmula com catálogo de variáveis
   disponíveis (custo, ipi_entrada, ipi_saida, preco, taxa_marketplace,
   taxa_fixa, frete, retorno, alíquotas do perfil e resultados
   intermediários nomeados), operadores aritméticos, parênteses e funções
   seguras (mínimo, máximo, arredondar, condicional simples).
   - **Segurança obrigatória:** interpretar a fórmula com parser próprio
     (AST) e lista branca de variáveis/funções. **Proibido** `eval`,
     execução de código do usuário, acesso a banco/rede/arquivo a partir da
     fórmula. Limites de tamanho e de tempo de execução.
   - Validação ao salvar: sintaxe, variável desconhecida, divisão por zero
     potencial, referência circular entre resultados intermediários,
     unidades coerentes (R$ × %).
   - **Pré-visualização obrigatória antes de publicar:** rodar a fórmula
     nova/editada contra casos de teste (os da seção 9 e casos do usuário)
     e mostrar lado a lado resultado antigo × novo. Publicar exige
     confirmação; rascunho não afeta simulações.
   - Fórmula também é versionada, com histórico (quem, quando, o quê),
     possibilidade de voltar à versão anterior e de desativar perfil/
     fórmula sem apagar (simulações antigas continuam legíveis).
4. Perfis e fórmulas padrão da empresa (seção 4) vêm como seed marcados
   como “padrão”: podem ser duplicados e editados, mas a edição cria nova
   versão — nunca altera a versão já usada em simulações salvas.

## 7. Interface (aba Precificação)

Seguir o padrão visual e de componentes do ERP atual.

- **Lista de anúncios** (ML + Shopee) com busca/filtros: marketplace, SKU,
  título, preço atual, perfil aplicado, custo/IPI (com origem), margem
  atual em R$ e % e semáforo configurável (ex.: vermelho < 10%, amarelo
  10–20%, verde > 20%). Anúncio sem custo ou sem perfil aparece como
  **pendência**, não como margem zero.
- **Tela do anúncio:** dados sincronizados (com data da sincronização),
  seleção de perfil, campos editáveis de custo/IPI/taxa/frete/retorno com
  origem de cada valor, alternância preço → margem / margem → preço,
  detalhamento linha a linha, comparativo do mesmo produto em ML × Shopee
  quando houver vínculo, e botão para salvar a simulação (com snapshot
  completo das entradas, perfil e versão da fórmula).
- **Área de perfis e fórmulas:** lista, criar/duplicar/editar/desativar,
  editor de parâmetros, editor de fórmula com pré-visualização e
  histórico de versões.
- **Área de vínculos (de-para):** fila de pendências, sugestões com
  confirmação, importação em massa por planilha.
- Estados vazios, de erro e de carregamento tratados; mensagens em
  português, claras para usuário não técnico; valores em R$ e % formatados
  no padrão brasileiro.

## 8. Pontos que NÃO devem ser “corrigidos” sem minha aprovação

A planilha atual tem comportamentos que podem ser regra fiscal da empresa
(TTD 478) ou descuido — replique como está e apenas sinalize no relatório:

1. Na família TTD, o ICMS de entrada é subtraído no custo com crédito e
   somado de volta no imposto da venda (na margem, o crédito de ICMS da
   compra se cancela; só o de PIS/COFINS conta).
2. “Venda sem IPI” usa `preco * (1 - ipi_saida%)`, não `preco / (1 + ipi%)`.
3. A difal é uma **média estimada** por perfil, não o difal real por UF.
4. Não há embalagem, ads nem provisão de devolução nas fórmulas atuais;
   se forem incluídos, que seja como parâmetros opcionais desligados por
   padrão, sem mudar os resultados dos perfis padrão.

## 9. Testes obrigatórios (casos reais da planilha)

O motor deve reproduzir estes resultados (tolerância de R$ 0,01 e
0,01 ponto percentual), nos dois sentidos quando aplicável:

| Caso | Entradas principais | Receita líquida | Margem R$ | Margem % |
|---|---|---|---|---|
| Dropshipping | custo 129,00; IPI ent. 0%; preço 199,00; taxa 11,5%; frete 6,75 | 113,70 | 1,31 | 1,16% |
| Nacional Revenda | custo 58,24; IPI ent. 0%; preço 164,90; taxa 11,5%; frete 20,45 | 84,66 | 38,15 | 45,06% |
| Simples Nacional | custo 138,47; IPI ent. 9,75%; preço 293,07; taxa 11,5%; frete 26,25 | 172,98 | 33,82 | 19,55% |
| Importado por terceiro | custo 449,68; IPI ent. 0%; preço 789,00; taxa 11,5%; frete 57,28 | 461,09 | 69,33 | 15,04% |
| CS Fabricado Sem PPB | custo c/ crédito 138,47; IPI saída 0%; preço 322,37; taxa 16,5%; frete 26,25 | 153,08 | 14,61 | 9,54% |
| CS importado | custo 15,76; IPI saída 3,25%; preço 48,80; taxa 11,5%; frete 8,25 | 28,69 | 12,93 | 45,06% |
| Painel Solar Importado | custo 931,36; IPI saída 0%; preço 1.545,00; taxa 11,5%; frete 126,40 | 1.098,01 | 166,65 | 15,18% |

Reverso: Nacional Revenda com margem desejada de 45,06% ⇒ preço R$ 164,90;
CS importado com 45,06% ⇒ R$ 48,80; CS Fabricado com 9,54% ⇒ R$ 322,37
(antes do arredondamento psicológico).

Cobrir também: margem impossível (denominador ≤ 0), receita negativa,
custo/IPI ausentes, perfil novo criado pela interface, fórmula editada com
erro de sintaxe/variável inválida/circular, publicação de nova versão sem
alterar simulações antigas, e regressão do restante do ERP.

## 10. Fases de entrega

1. **Auditoria + plano** (sem código): mapa do projeto, onde o módulo entra,
   arquivos/migrations previstos, riscos e dúvidas. Aguardar aprovação.
2. **Motor de cálculo + perfis seed + testes** da seção 9.
3. **Modelo de dados** (perfis, versões, fórmulas, vínculos de-para,
   simulações com snapshot) com migrations aditivas e reversíveis.
4. **Telas**: lista, anúncio/simulação, perfis e editor de fórmulas,
   vínculos — atrás de feature flag.
5. **Validação comigo**: rodar os casos reais, comparar com a planilha,
   ajustar, e só então ligar a flag.

Em cada fase, reporte: o que foi feito, arquivos alterados, testes
executados e resultado, e o que falta. Se encontrar algo no código atual
que conflite com este prompt, **pare e me pergunte** em vez de improvisar.
