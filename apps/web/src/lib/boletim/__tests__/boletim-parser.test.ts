import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateBoletimCostComparison,
  parseBoletimEntradaText,
  parsePtBrBoletimNumber,
} from "../boletim-parser";
import { buildTelegramCostAlertsMessage } from "../telegram-notifier";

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

test("Boletim Parser: converte números pt-BR e calcula custo unitário real (Valor Tot / Quantid.) sem confiar no Vlr.Unit. arredondado", () => {
  assert.equal(parsePtBrBoletimNumber("8.840,00"), 8840);
  assert.equal(parsePtBrBoletimNumber("52.635,55"), 52635.55);
  assert.equal(parsePtBrBoletimNumber("3,25"), 3.25);

  const invoices = parseBoletimEntradaText(REAL_BOLETIM_1);
  assert.equal(invoices.length, 1);

  const inv = invoices[0];
  assert.equal(inv.numeroNf, "000017832");
  assert.equal(inv.fornecedor, "MEGACABOS INDE COMERCIO DE CABOS ESPECI");
  assert.equal(inv.itens.length, 1);

  const cabo = inv.itens[0];
  assert.equal(cabo.codigoMaterial, "001026000000003");
  assert.equal(cabo.quantidadeTotal, 20000);
  assert.equal(cabo.valorTotalNf, 8840);
  // 8840 / 20000 = 0.442 (e NÃO 0.44 arredondado!)
  assert.equal(cabo.custoUnitarioReal, 0.442);
  assert.equal(cabo.ipiPct, 3.25);
  // 0.442 * 1.0325 = 0.456365 -> 0.4564
  assert.equal(cabo.custoFinalComIpi, 0.4564);
});

test("Boletim Parser: agrupa códigos repetidos na mesma NF (média ponderada) e ignora rodapé de duplicatas", () => {
  const invoices = parseBoletimEntradaText(REAL_BOLETIM_2_WITH_FOOTER);
  assert.equal(invoices.length, 1);

  const inv = invoices[0];
  assert.equal(inv.numeroNf, "000262330");
  assert.equal(inv.fornecedor, "INDUSTRIA ROSSI ELETROMECANICA LTDA");
  assert.equal(inv.itens.length, 2);

  const central = inv.itens.find((x) => x.codigoMaterial === "000138000000812")!;
  assert.equal(central.linhasAgrupadas, 2);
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

test("Boletim Comparação & Telegram: respeita tolerância (<= R$ 0,01 ou < 0,5%) e formata mensagem consolidada", () => {
  // 1. Não cadastrado -> sempre alerta
  const unreg = evaluateBoletimCostComparison({
    produtoId: null,
    custoAnterior: null,
    ipiAnterior: null,
    custoNovo: 23.209,
    ipiNovo: 13,
  });
  assert.equal(unreg.shouldAlert, true);
  assert.equal(unreg.tipo, "nao_cadastrado");

  // 2. Diferença de arredondamento (< 0,5%, ex: 131.59 vs 131.5889) -> ignora!
  const minorDiff = evaluateBoletimCostComparison({
    produtoId: "prod-1",
    custoAnterior: 131.59,
    ipiAnterior: 0,
    custoNovo: 131.5889,
    ipiNovo: 0,
  });
  assert.equal(minorDiff.shouldAlert, false);

  // 3. Diferença <= R$ 0,01 (ex: R$ 0,442 vs R$ 0,450 = R$ 0,008 mesmo sendo +1,8%) -> ignora!
  const subCentDiff = evaluateBoletimCostComparison({
    produtoId: "prod-2",
    custoAnterior: 0.442,
    ipiAnterior: 0,
    custoNovo: 0.45,
    ipiNovo: 0,
  });
  assert.equal(subCentDiff.shouldAlert, false);

  // 4. Aumento real (> R$ 0,01 e >= 0,5%, ex: R$ 120,00 -> R$ 131,5889 = +9,66%) -> alerta!
  const realIncrease = evaluateBoletimCostComparison({
    produtoId: "prod-1",
    custoAnterior: 120,
    ipiAnterior: 0,
    custoNovo: 131.5889,
    ipiNovo: 0,
  });
  assert.equal(realIncrease.shouldAlert, true);
  assert.equal(realIncrease.tipo, "alteracao_custo");
  assert.equal(realIncrease.variacaoPercentual, 9.6574);

  const msgs = buildTelegramCostAlertsMessage(
    [
      {
        numeroNf: "000262330",
        fornecedor: "INDUSTRIA ROSSI & CIA <LTDA>",
        codigoMaterial: "000138000000812",
        descricao: "CENTRAL WKXH90",
        tipo: "alteracao_custo",
        custoAnterior: 120,
        ipiAnterior: 0,
        custoNovo: 131.5889,
        ipiNovo: 0,
        custoFinalAnterior: 120,
        custoFinalNovo: 131.5889,
        variacaoPercentual: 9.66,
      },
    ],
    "https://erp.exemplo.com"
  );
  assert.equal(msgs.length, 1);
  assert.ok(msgs[0].includes("000262330"));
  assert.ok(msgs[0].includes("INDUSTRIA ROSSI &amp; CIA &lt;LTDA&gt;"));
  assert.ok(msgs[0].includes("+9,66%"));
  assert.ok(msgs[0].includes("/precificacao?tab=alertas"));
});
