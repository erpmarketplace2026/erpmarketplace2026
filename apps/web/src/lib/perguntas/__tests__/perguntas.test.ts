import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFreightAnswerText,
  buildFreightQuotesCsv,
  buildTranslovatoQuotePayload,
  calculateTranslovatoVolumeMetrics,
  calculateTwoStepFreightQuote,
  convertDimensionToMeters,
  DEFAULT_QUICK_REPLY_TEMPLATES,
  DEFAULT_TRANSLOVATO_COMPANY,
  detectFreightIntent,
  extractBuyerFirstName,
  extractCepFromQuestionText,
  extractDefaultQuoteProductLabel,
  extractListingTitleQuantity,
  formatCustomerDisplayForSheet,
  formatStateUfFull,
  getGreetingByBrazilHour,
  interpolateQuickReplyTemplate,
  replaceGreetingBuyerFirstName,
  resolveInitialFreightQuoteValues,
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

  // Nunca deve usar apelidos/códigos do ML como SORA1605827 na saudação!
  assert.equal(extractBuyerFirstName("SORA1605827"), "");
  assert.equal(extractBuyerFirstName("SA20240814160055"), "");
  assert.equal(extractBuyerFirstName("HELDERDOUGLAS", { isNicknameOnly: true }), "");

  // Se o operador colar "Rafael Soares (SORA1605827)" direto do ML, extrai só "Rafael"!
  assert.equal(extractBuyerFirstName("Rafael Soares (SORA1605827)"), "Rafael");
  assert.equal(
    formatCustomerDisplayForSheet({
      realOrTypedName: "Rafael Soares (SORA1605827)",
      nickname: "SORA1605827",
    }),
    "Rafael Soares (SORA1605827)"
  );

  // Sem nome preenchido -> "Bom dia! O valor..." (sem código estranho)
  const answerNoName = buildFreightAnswerText({
    greeting: "Bom dia",
    buyerFirstName: "",
    quantity: 1,
    productLabel: "600W",
    cep: "35455310",
    uf: "MG",
    city: "Itabirito",
    freightPriceRs: "209,00",
    deliveryBusinessDays: "7",
  });
  assert.ok(answerNoName.startsWith("Bom dia! O valor do frete de 01 módulo 600W"));

  // E ao digitar "Rafael Soares" no campo rápido, atualiza o rascunho ao vivo para "Bom dia Rafael!"
  const liveUpdated = replaceGreetingBuyerFirstName(answerNoName, "Rafael Soares");
  assert.ok(liveUpdated.startsWith("Bom dia Rafael! O valor do frete de 01 módulo 600W"));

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
      informedDeliveryBusinessDays: 14,
      quote1Code: null,
      fullInvoiceValue: calc.fullInvoiceValue,
      freightQuote2Amount: 199.0,
      quote2Code: "15BEAFB7E5",
      freightWithMarginAmount: calc.freightWithMarginAmount,
      freightInformedAmount: calc.suggestedInformedAmount,
    },
  ]);

  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes("29/11/2026;Translovato;Vanessa (VANASEIXAS);01 placa;48289000;Mata de São João;BA - Bahia;856,99;199,06;13;;1.056,05;199,00;15BEAFB7E5;208,95;209,00;14"));
});

test("Perguntas: calcula métricas da Etapa 4 Translovato (cm/mm -> metros, × Qtd e payload Etapas 1, 2 e 4)", () => {
  assert.equal(convertDimensionToMeters(227.8, "cm"), 2.278);
  assert.equal(convertDimensionToMeters(1134, "mm"), 1.134);
  assert.equal(convertDimensionToMeters(0.035, "m"), 0.035);

  // 4 placas solares de 600W: R$ 856,99 cada, 31.500g (31,5kg), 227,8 x 113,4 x 3,5 cm
  const metrics = calculateTranslovatoVolumeMetrics({
    quantity: 4,
    unitPriceRs: 856.99,
    unitWeightGrams: 31500,
    unitHeight: 227.8,
    unitWidth: 113.4,
    unitDepth: 3.5,
    dimensionUnit: "cm",
  });

  assert.equal(metrics.volumesQty, 4);
  assert.equal(metrics.calculatedInvoiceValueRs, 3427.96);
  assert.equal(metrics.effectiveInvoiceValueRs, 3427.96);
  assert.equal(metrics.totalWeightKg, 126);
  assert.equal(metrics.heightM, 2.278);
  assert.equal(metrics.widthM, 1.134);
  assert.equal(metrics.depthM, 0.035);
  assert.equal(metrics.totalCubageM3, 0.3617);

  // Override manual de Valor da NF (caso o anúncio já seja um Kit)
  const kitOverride = calculateTranslovatoVolumeMetrics({
    quantity: 2,
    unitPriceRs: 1700,
    invoiceOverrideRs: "1.700,00",
    unitWeightGrams: 31500,
  });
  assert.equal(kitOverride.isInvoiceOverridden, true);
  assert.equal(kitOverride.effectiveInvoiceValueRs, 1700);
  assert.equal(kitOverride.totalWeightKg, 63);

  // Payload completo Etapas 1, 2 e 4 para API Translovato
  const payload = buildTranslovatoQuotePayload({
    destinationCep: "75115-660",
    destinationUf: "GO",
    destinationCity: "Anápolis",
    invoiceValueRs: metrics.effectiveInvoiceValueRs,
    totalWeightKg: metrics.totalWeightKg,
    volumesQty: metrics.volumesQty,
    heightM: metrics.heightM,
    widthM: metrics.widthM,
    depthM: metrics.depthM,
    erpProductCode: "MOD-600W",
  });

  assert.equal(payload.sender.cnpj, DEFAULT_TRANSLOVATO_COMPANY.senderCnpjDigits);
  assert.equal(payload.sender.collectCep, "88075000");
  assert.equal(payload.recipient.redispatch, false);
  assert.equal(payload.recipient.document, DEFAULT_TRANSLOVATO_COMPANY.senderCnpjDigits);
  assert.equal(payload.recipient.deliveryCep, "75115660");
  assert.equal(payload.cargo.invoiceValueRs, 3427.96);
  assert.equal(payload.cargo.totalWeightKg, 126);
  assert.equal(payload.cargo.volumes[0].quantity, 4);
  assert.equal(payload.cargo.volumes[0].heightM, 2.278);
});

test("Perguntas: detecta quantidade de placas no título do anúncio (Kit) sem duplicar o Valor da NF", () => {
  assert.equal(
    extractListingTitleQuantity(
      "02 Placas Energia Solar Módulo Painel Fotovoltaico 600w Cinza"
    ),
    2
  );
  assert.equal(
    extractListingTitleQuantity(
      "03 Painel Módulo Placa Energia Solar Fotovoltaico 600w Cinza"
    ),
    3
  );
  assert.equal(
    extractListingTitleQuantity("Kit com 4 Placas Solares 600W Monocristalino"),
    4
  );
  assert.equal(
    extractListingTitleQuantity("Placa Solar Fotovoltaica 600W Monocristalino"),
    null
  );

  // Pergunta sem quantidade + título "02 Placas" (R$ 1.665,99) -> Qtd = 2, Unitário = R$ 833,00 (sem dobrar NF!)
  const kit2 = resolveInitialFreightQuoteValues({
    questionQuantity: null,
    listingTitle: "02 Placas Energia Solar Módulo Painel Fotovoltaico 600w Cinza",
    listingPriceRs: 1665.99,
  });
  assert.equal(kit2.quantity, 2);
  assert.equal(kit2.titleQuantity, 2);
  assert.equal(kit2.unitPriceRs, 833);

  // Se o comprador pedir quantidade explícita na pergunta (ex: 5 placas), a pergunta tem prioridade
  const overrideByQuestion = resolveInitialFreightQuoteValues({
    questionQuantity: 5,
    listingTitle: "02 Placas Energia Solar Módulo Painel Fotovoltaico 600w Cinza",
    listingPriceRs: 1665.99,
  });
  assert.equal(overrideByQuestion.quantity, 5);
  assert.equal(overrideByQuestion.unitPriceRs, 833);

  // Anúncio unitário sem número no título -> Qtd = 1 e preço integral
  const single = resolveInitialFreightQuoteValues({
    questionQuantity: null,
    listingTitle: "Placa Solar Fotovoltaica 600W Monocristalino",
    listingPriceRs: 832.99,
  });
  assert.equal(single.quantity, 1);
  assert.equal(single.titleQuantity, null);
  assert.equal(single.unitPriceRs, 832.99);

  // Caso real: "de 2 kits, ou seja, 4 módulos de 600W" em anúncio de "02 Placas" -> 4 módulos (não multiplica 2x!)
  const realExplicit = detectFreightIntent(
    "Olá! Qual o valor do frete e o prazo de entrega para o CEP 64004-470 (Teresina/PI) de 2 kits, ou seja, 4 módulos de 600W?"
  );
  assert.equal(realExplicit.detectedQuantity, 4);
  assert.equal(realExplicit.detectedQuantityUnit, "module");
  const resolvedExplicit = resolveInitialFreightQuoteValues({
    questionQuantity: realExplicit.detectedQuantity,
    questionQuantityUnit: realExplicit.detectedQuantityUnit,
    listingTitle: "02 Placas Energia Solar Módulo Painel Fotovoltaico 600w Cinza",
    listingPriceRs: 1665.99,
  });
  assert.equal(resolvedExplicit.quantity, 4);
  assert.equal(resolvedExplicit.unitPriceRs, 833);

  // Caso de automação: cliente pede apenas "2 kits" em anúncio de "02 Placas" -> 2 × 2 = 4 peças!
  const kitsOnly = detectFreightIntent("Qual o frete para CEP 64004-470 de 2 kits?");
  assert.equal(kitsOnly.detectedQuantity, 2);
  assert.equal(kitsOnly.detectedQuantityUnit, "kit");
  const resolvedKits = resolveInitialFreightQuoteValues({
    questionQuantity: kitsOnly.detectedQuantity,
    questionQuantityUnit: kitsOnly.detectedQuantityUnit,
    listingTitle: "02 Placas Energia Solar Módulo Painel Fotovoltaico 600w Cinza",
    listingPriceRs: 1665.99,
  });
  assert.equal(resolvedKits.quantity, 4);
  assert.equal(resolvedKits.unitPriceRs, 833);
});
