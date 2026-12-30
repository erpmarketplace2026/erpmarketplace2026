import assert from "node:assert/strict";
import test from "node:test";
import {
  brDateToIsoDate,
  evaluateProtheusTriageStep,
  extractValidBoletimTextsFromPayload,
  parseBoletimEntradaText,
  parsePtBrBoletimNumber,
  type ExistingProtheusTriageRow,
} from "../boletim-parser";
import { buildTelegramProtheusAlertsMessages } from "../telegram-notifier";

const REAL_BOLETIM_1 = `
BOLETIM DE ENTRADA      Material recebido em: 28/12/2026
Dados do Fornecedor                                     |Nota Fiscal| Espec| Tipo da Nota            | Emissao  | Vencto
001026/01 - MEGACABOS INDE COMERCIO DE CABOS ESPECI     | 2    000017832| SPED |Normal                |21/12/2026|Diversos
------------------------------------------------ DADOS DA NOTA FISCAL ------------------------------------------------
Codigo Material|UN|Descr.da Mercadoria                               | NCM      |Quantid.|Vlr.Unit.|Valor Tot|IPI |ICMS |TES|CFOP
001026000000003|MT|CABO DE ALARME MULTICORES 4X50 ULTRA - 2571/2573  |85444900  |20000,00|    0,44| 8.840,00|3,25|12,00|217|2102
 Observação Ped:
`;

const REAL_BOLETIM_2_WITH_FOOTER = `
Usuario: Larissa Cardoso Data Base: 29/12/2026
**********************************************************************************************************************
BOLETIM DE ENTRADA      Material recebido em: 28/12/2026
Comercio-Centro de Distribuicao - CNPJ/CPF: 78323094001603 Ins. Estad.: 261800264
----------------------------------------------------------------------------------------------------------------------
Dados do Fornecedor                                     |Nota Fiscal| Espec| Tipo da Nota            | Emissao  | Vencto
000138/01 - INDUSTRIA ROSSI ELETROMECANICA LTDA         | 1    000262330| SPED |Normal                |16/12/2026|Diversos
ADE CONJUNTO 05 LOTES 29 E 30                           | Valor Total                      58.546,06
------------------------------------------------ DADOS DA NOTA FISCAL ------------------------------------------------
Codigo Material|UN|Descr.da Mercadoria                               | NCM      |Quantid.|Vlr.Unit.|Valor Tot|IPI |ICMS |TES|CFOP
000138000000812|PC|CENTRAL DE COMANDO WKXH90 433 MHZ - HALL - 17498  |84799090  |  400,00|  131,59|52.635,55| 0,00|12,00|001|2102
 Observação Ped:
000138000000812|PC|CENTRAL DE COMANDO WKXH90 433 MHZ - HALL - 17498  |84799090  |   21,00|  131,59| 2.763,37| 0,00|12,00|001|2102
 Observação Ped:
000138000000879|PC|RADIO TRANSMISSOR CHAVEIRO NHCS SAW 433 - AZUL - 1|85269200  |  120,00|   23,21| 2.785,08|13,00|12,00|217|2102
 Observação Ped:
------------------------------------------------ TOTAIS DA NOTA FISCAL -----------------------------------------------
 BASE DE CALCULO ICMS|  VALOR DO ICMS     |BASE CALC.ICMS SUBST.| VALOR ICMS SUBST.  |VALOR TOTAL DOS PRODUTOS|  DESCONTOS
            58.184,00|           6.982,08|                  0,00|               0,00 |              58.184,00 |           0,00
--------------------------------------------- DESDOBRAMENTO DE DUPLICATAS --------------------------------------------
Ser|Titulo/Parc. | Vencto  |Valor do Titulo | Natureza
161|000262330    0013/01/2027|       11.709,21| 1201001
`;

test("Boletim Parser (Exemplo 1): extrai NF, fornecedor, data e calcula custo real 4 casas (Valor Tot / Quantid.)", () => {
  assert.equal(parsePtBrBoletimNumber("8.840,00"), 8840);
  assert.equal(parsePtBrBoletimNumber("52.635,55"), 52635.55);
  assert.equal(parsePtBrBoletimNumber("3,25"), 3.25);
  assert.equal(brDateToIsoDate("28/12/2026"), "2026-12-28");

  const invoices = parseBoletimEntradaText(REAL_BOLETIM_1);
  assert.equal(invoices.length, 1);

  const inv = invoices[0];
  assert.equal(inv.numeroNf, "000017832");
  assert.equal(inv.codigoFornecedor, "001026/01");
  assert.equal(inv.fornecedor, "001026/01 - MEGACABOS INDE COMERCIO DE CABOS ESPECI");
  assert.equal(inv.fornecedorNomeLimpo, "MEGACABOS INDE COMERCIO DE CABOS ESPECI");
  assert.equal(inv.dataRecebimentoBr, "28/12/2026");
  assert.equal(inv.dataEmissaoBr, "21/12/2026");
  assert.equal(inv.dataEntradaIso, "2026-12-28");
  assert.equal(inv.itens.length, 1);

  const cabo = inv.itens[0];
  assert.equal(cabo.codigoMaterial, "001026000000003");
  assert.equal(cabo.unidade, "MT");
  assert.equal(cabo.ncm, "85444900");
  assert.equal(cabo.quantidadeTotal, 20000);
  assert.equal(cabo.valorTotalNf, 8840);
  // 8840 / 20000 = 0.4420 (precisão de 4 casas, não usa o 0,44 arredondado)
  assert.equal(cabo.custoUnitarioReal, 0.442);
  assert.equal(cabo.ipiPct, 3.25);
  // 0.442 * 1.0325 = 0.456365 -> 0.4564
  assert.equal(cabo.custoFinalComIpi, 0.4564);
});

test("Boletim Parser (Exemplo 2): agrupa mesmo código repetido na NF e ignora rodapé TOTAIS DA NOTA FISCAL", () => {
  const invoices = parseBoletimEntradaText(REAL_BOLETIM_2_WITH_FOOTER);
  assert.equal(invoices.length, 1);

  const inv = invoices[0];
  assert.equal(inv.numeroNf, "000262330");
  assert.equal(inv.fornecedor, "000138/01 - INDUSTRIA ROSSI ELETROMECANICA LTDA");
  assert.equal(inv.dataEntradaIso, "2026-12-28");
  assert.equal(inv.itens.length, 2);

  const central = inv.itens.find((x) => x.codigoMaterial === "000138000000812")!;
  assert.equal(central.linhasAgrupadas, 2);
  assert.equal(central.unidade, "PC");
  assert.equal(central.quantidadeTotal, 421);
  assert.equal(central.valorTotalNf, 55398.92);
  // 55398.92 / 421 = 131.5888836... -> 131.5889
  assert.equal(central.custoUnitarioReal, 131.5889);
  assert.equal(central.ipiPct, 0);
  assert.equal(central.custoFinalComIpi, 131.5889);

  const controle = inv.itens.find((x) => x.codigoMaterial === "000138000000879")!;
  assert.equal(controle.linhasAgrupadas, 1);
  assert.equal(controle.quantidadeTotal, 120);
  assert.equal(controle.valorTotalNf, 2785.08);
  // 2785.08 / 120 = 23.209
  assert.equal(controle.custoUnitarioReal, 23.209);
  assert.equal(controle.ipiPct, 13);
  // 23.209 * 1.13 = 26.22617 -> 26.2262
  assert.equal(controle.custoFinalComIpi, 26.2262);
});

test("Extração de Payload: lê apenas anexos .txt com BOLETIM DE ENTRADA e usa corpoTexto como fallback", () => {
  const fromAttachment = extractValidBoletimTextsFromPayload({
    corpoTexto: "E-mail encaminhado pelo Protheus",
    anexos: [
      { nome: "assinatura.txt", mimeType: "text/plain", texto: "Assinatura corporativa", base64: null },
      { nome: "boletim_17832.txt", mimeType: "text/plain", texto: REAL_BOLETIM_1, base64: null },
    ],
  });
  assert.equal(fromAttachment.length, 1);
  assert.ok(fromAttachment[0].includes("000017832"));

  const fromFallbackBody = extractValidBoletimTextsFromPayload({
    corpoTexto: REAL_BOLETIM_2_WITH_FOOTER,
    anexos: [],
  });
  assert.equal(fromFallbackBody.length, 1);
  assert.ok(fromFallbackBody[0].includes("000262330"));
});

test("Triagem & Telegram: detecta código novo, ignora arredondamento irrelevante e sinaliza alteração real de custo ou IPI", () => {
  // 1. Código inédito na triagem -> status 'novo' e alteracao_pendente = true
  const newItem = evaluateProtheusTriageStep({
    existing: null,
    custoUnitarioNovo: 0.442,
    ipiNovo: 3.25,
  });
  assert.equal(newItem.isNewCode, true);
  assert.equal(newItem.status, "novo");
  assert.equal(newItem.alteracaoPendente, true);
  assert.equal(newItem.shouldNotifyTelegram, true);
  assert.equal(newItem.custoFinalAtual, 0.4564);

  const baseExisting: ExistingProtheusTriageRow = {
    id: "tri-1",
    codigo_material: "000138000000812",
    custo_anterior: null,
    custo_atual: 131.59,
    ipi_anterior: null,
    ipi_atual: 0,
    custo_final_anterior: null,
    custo_final_atual: 131.59,
    variacao_custo_pct: null,
    variacao_ipi_diff: null,
    status: "sincronizado",
    alteracao_pendente: false,
    produto_erp_id: "prod-1",
  };

  // 2. Diferença de arredondamento (131.59 -> 131.5889: diff 0.0011 <= 0.01 e var < 0.5%) -> sem alerta
  const roundingOnly = evaluateProtheusTriageStep({
    existing: baseExisting,
    custoUnitarioNovo: 131.5889,
    ipiNovo: 0,
  });
  assert.equal(roundingOnly.hasRelevantChange, false);
  assert.equal(roundingOnly.shouldNotifyTelegram, false);
  assert.equal(roundingOnly.status, "sincronizado");
  assert.equal(roundingOnly.alteracaoPendente, false);

  // 3. Alteração real de custo (0.40 -> 0.442: diff 0.042 > 0.01 e +10.50% >= 0.5%) -> 'alterado'
  const caboExisting: ExistingProtheusTriageRow = {
    ...baseExisting,
    codigo_material: "001026000000003",
    custo_atual: 0.4,
    ipi_atual: 3.25,
    custo_final_atual: 0.413,
  };
  const costIncrease = evaluateProtheusTriageStep({
    existing: caboExisting,
    custoUnitarioNovo: 0.442,
    ipiNovo: 3.25,
  });
  assert.equal(costIncrease.hasRelevantChange, true);
  assert.equal(costIncrease.shouldNotifyTelegram, true);
  assert.equal(costIncrease.status, "alterado");
  assert.equal(costIncrease.alteracaoPendente, true);
  assert.equal(costIncrease.custoAnterior, 0.4);
  assert.equal(costIncrease.custoAtual, 0.442);
  assert.equal(costIncrease.variacaoCustoPct, 10.5);

  // 4. Alteração apenas de IPI (0% -> 13%) -> 'alterado'
  const ipiChange = evaluateProtheusTriageStep({
    existing: baseExisting,
    custoUnitarioNovo: 131.59,
    ipiNovo: 13,
  });
  assert.equal(ipiChange.hasRelevantChange, true);
  assert.equal(ipiChange.status, "alterado");
  assert.equal(ipiChange.ipiAnterior, 0);
  assert.equal(ipiChange.ipiAtual, 13);
  assert.equal(ipiChange.variacaoIpiDiff, 13);

  // 5. Mensagem consolidada do Telegram
  const msgs = buildTelegramProtheusAlertsMessages(
    [
      {
        numeroNf: "000017832",
        fornecedor: "001026/01 - MEGACABOS & CIA <LTDA>",
        items: [
          {
            codigoMaterial: "001026000000003",
            descricao: "CABO DE ALARME MULTICORES 4X50 ULTRA",
            isNewCode: false,
            custoAnterior: 0.4,
            custoAtual: 0.442,
            variacaoCustoPct: 10.5,
            ipiAnterior: 3.25,
            ipiAtual: 3.25,
            custoFinalAtual: 0.4564,
          },
        ],
      },
    ],
    "https://erp.exemplo.com"
  );
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("000017832"));
  assert.ok(msgs[0].includes("MEGACABOS &amp; CIA &lt;LTDA&gt;"));
  assert.ok(msgs[0].includes("+10,50%"));
  assert.ok(msgs[0].includes("/custos-protheus"));
});
