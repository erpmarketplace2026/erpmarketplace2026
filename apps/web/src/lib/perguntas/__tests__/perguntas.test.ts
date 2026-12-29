import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFreightAnswerText,
  detectFreightIntent,
  extractBuyerFirstName,
  extractCepFromQuestionText,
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
