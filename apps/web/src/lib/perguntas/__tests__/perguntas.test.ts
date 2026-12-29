import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFreightAnswerText,
  buildFreightQuotesCsv,
  calculateTwoStepFreightQuote,
  DEFAULT_QUICK_REPLY_TEMPLATES,
  detectFreightIntent,
  extractBuyerFirstName,
  extractCepFromQuestionText,
  extractDefaultQuoteProductLabel,
  formatStateUfFull,
  getGreetingByBrazilHour,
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

test("Perguntas: monta resposta completa de cotação de frete com singular/plural, horário e interpola templates", () => {
  const firstName = extractBuyerFirstName("Fernando Silva");
  assert.equal(firstName, "Fernando");

  // Saudação automática por horário de Brasília (UTC-3)
  assert.equal(getGreetingByBrazilHour(new Date("2026-12-29T12:00:00Z")), "Bom dia"); // 09:00 BRT
  assert.equal(getGreetingByBrazilHour(new Date("2026-12-29T18:00:00Z")), "Boa tarde"); // 15:00 BRT
  assert.equal(getGreetingByBrazilHour(new Date("2026-12-29T23:00:00Z")), "Boa noite"); // 20:00 BRT

  // Extração inteligente de potência solar do título do anúncio
  assert.equal(
    extractDefaultQuoteProductLabel("Placa Solar Fotovoltaica 600W Monocristalino"),
    "600W"
  );
  assert.equal(extractDefaultQuoteProductLabel("Central WKX90"), "Central WKX90");

  // Singular: 01 módulo
  const answerSingular = buildFreightAnswerText({
    greeting: "Bom dia",
    buyerFirstName: firstName,
    quantity: 1,
    productLabel: "600W",
    cep: "75115660",
    uf: "GO",
    city: "Anapolis",
    freightPriceRs: "710,00",
    deliveryBusinessDays: "6",
    quoteCode: "B11A70D18A",
  });

  assert.ok(
    answerSingular.startsWith(
      "Bom dia Fernando! O valor do frete de 01 módulo 600W para o CEP 75115-660 (ANAPOLIS - GO) é de R$ 710,00, com previsão de entrega de 06 dias úteis após o pagamento do frete. Cotação B11A70D18A\n"
    )
  );
  assert.ok(answerSingular.includes("www.mercadolivre.com.br/pagina/segonline"));
  assert.ok(answerSingular.includes("Agradecemos o contato e permanecemos à disposição. Grande abraço!"));

  // Plural: 04 módulos
  const answerPlural = buildFreightAnswerText({
    greeting: "Boa noite",
    buyerFirstName: "Wanderson",
    quantity: 4,
    productLabel: "600W",
    cep: "21540830",
    uf: "RJ",
    city: "Rio de Janeiro",
    freightPriceRs: 401,
    deliveryBusinessDays: 7,
    quoteCode: "B11A70D18A",
  });
  assert.ok(
    answerPlural.startsWith(
      "Boa noite Wanderson! O valor do frete de 04 módulos 600W para o CEP 21540-830 (RIO DE JANEIRO - RJ) é de R$ 401,00, com previsão de entrega de 07 dias úteis após o pagamento do frete. Cotação B11A70D18A\n"
    )
  );

  // Template padrão "Frete Cotado (Transportadora)" interpola todos os campos
  const freightTemplate = DEFAULT_QUICK_REPLY_TEMPLATES.find((t) => t.id === "tpl-frete-cotado")!;
  const interpolated = interpolateQuickReplyTemplate(freightTemplate.body, {
    greeting: "Boa tarde",
    buyerFirstName: "Fernando",
    quantity: 2,
    productLabel: "600W",
    cep: "75115660",
    city: "Anápolis",
    uf: "GO",
    freightPriceRs: 710,
    deliveryBusinessDays: 6,
    quoteCode: "XYZ123",
  });
  assert.ok(
    interpolated.startsWith(
      "Boa tarde Fernando! O valor do frete de 02 módulos 600W para o CEP 75115-660 (ANÁPOLIS - GO) é de R$ 710,00, com previsão de entrega de 06 dias úteis após o pagamento do frete. Cotação XYZ123\n"
    )
  );
  assert.ok(interpolated.includes("www.mercadolivre.com.br/pagina/segonline"));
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
