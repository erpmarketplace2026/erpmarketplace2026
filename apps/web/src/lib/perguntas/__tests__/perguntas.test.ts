import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFreightAnswerText,
  buildFreightQuotesCsv,
  calculateTwoStepFreightQuote,
  detectFreightIntent,
  extractBuyerFirstName,
  extractCepFromQuestionText,
  formatStateUfFull,
  interpolateQuickReplyTemplate,
} from "../cep-and-freight";

test("Perguntas: detecta CEP em múltiplos formatos e intenção de frete (caso real da placa solar)", () => {
  const realQuestion =
    "Olá, gostaria de saber se vocês enviam para Mato Grosso (CEP 78600086), qual é o custo e quando chegaria.";
  const intent = detectFreightIntent(realQuestion);

  assert.equal(intent.isFreightQuestion, true);
  assert.equal(intent.detectedCep, "78600086");
  assert.equal(intent.formattedCep, "78600-086");
  assert.ok(intent.matchedKeywords.includes("cep"));
  assert.ok(intent.matchedKeywords.includes("envio"));

  assert.equal(extractCepFromQuestionText("Frete para 21.540-830 por favor"), "21540830");
  assert.equal(extractCepFromQuestionText("Meu cep é 88010-001, envia?"), "88010001");
  // Não deve confundir código MLB ou telefone celular de 11 dígitos com CEP
  assert.equal(extractCepFromQuestionText("Qual a potência do MLB3274179435?"), null);
  assert.equal(extractCepFromQuestionText("Meu telefone é 11999887766"), null);
});

test("Perguntas: monta resposta padrão de cotação de frete da transportadora e interpola templates", () => {
  const firstName = extractBuyerFirstName("Wanderson Borges Ataides");
  assert.equal(firstName, "Wanderson");

  const answer = buildFreightAnswerText({
    greeting: "Bom dia",
    buyerFirstName: firstName,
    productLabel: "04 módulos 600W",
    cep: "21540830",
    uf: "RJ",
    city: "Rio de Janeiro",
    freightPriceRs: "401,00",
    deliveryBusinessDays: "7",
    quoteCode: "B11A70D18A",
  });

  assert.equal(
    answer,
    "Bom dia Wanderson! O valor do frete de 04 módulos 600W para o CEP 21540-830 (RJ - Rio de Janeiro) é de R$ 401,00, com previsão de entrega de 07 dias úteis após o pagamento do frete. Cotação B11A70D18A."
  );

  const tpl = interpolateQuickReplyTemplate(
    "{saudacao} {nome}! Informe seu CEP para cotarmos {produto}.",
    { buyerFirstName: "Carlos", productLabel: "Central WKX90" }
  );
  assert.ok(tpl.includes("Carlos!"));
  assert.ok(tpl.includes("Central WKX90"));
});

test("Perguntas: calcula cotação em 2 etapas (NF cheia + 5% + arredondamento) e gera CSV exato da planilha", () => {
  // Caso real da planilha do usuário (Vanessa / Translovato / 01 placa / BA)
  const calc = calculateTwoStepFreightQuote({
    productInvoiceValue: 856.99,
    freightQuote1Amount: 199.06,
    freightQuote2Amount: 199.0,
    marginPct: 5,
  });

  assert.equal(calc.fullInvoiceValue, 1056.05);
  assert.equal(calc.freightWithMarginAmount, 208.95);
  assert.equal(calc.suggestedInformedAmount, 209);
  assert.equal(formatStateUfFull("BA"), "BA - Bahia");

  const csv = buildFreightQuotesCsv([
    {
      quoteDate: "2026-11-29",
      carrierName: "Translovato",
      customerName: "Vanessa (VANASEIXAS)",
      kitLabel: "01 placa",
      cep: "48289000",
      city: "Mata de São João",
      stateUf: "BA",
      productInvoiceValue: 856.99,
      freightQuote1Amount: 199.06,
      deliveryBusinessDays: 13,
      quote1Code: null,
      fullInvoiceValue: calc.fullInvoiceValue,
      freightQuote2Amount: 199.0,
      quote2Code: "15BEAFB7E5",
      freightWithMarginAmount: calc.freightWithMarginAmount,
      freightInformedAmount: calc.suggestedInformedAmount,
    },
  ]);

  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes("29/11/2026;Translovato;Vanessa (VANASEIXAS);01 placa;48289000;Mata de São João;BA - Bahia;856,99;199,06;13;;1.056,05;199,00;15BEAFB7E5;208,95;209,00"));
});
