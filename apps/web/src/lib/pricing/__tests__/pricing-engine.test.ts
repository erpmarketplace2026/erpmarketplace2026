import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPsychologicalPriceRounding,
  buildCanonicalListingIdentity,
  calculateMarginToPrice,
  calculatePriceToMargin,
  createDefaultSeedMarketplaceFeeRules,
  createImmutableSimulationSnapshot,
  createNextProfileVersion,
  Decimal,
  DecimalError,
  deduplicateListingsByCanonicalIdentity,
  deriveMlFixedFeeFromSyncedListing,
  duplicatePricingProfile,
  getSeedFormulaBySlug,
  getSeedProfileBySlug,
  replaySavedSimulationSnapshot,
  resolveListingPriceForSimulation,
  resolveShopeeListingFeesFromRule,
  resolveSkuCostAndIpi,
  SEED_PRICING_FORMULAS,
  SEED_PRICING_PROFILES,
  validateFormulaDefinition,
  type PricingFormulaDefinition,
} from "../index";

function assertWithinTolerance(actualStr: string | null, expectedStr: string, maxDiffStr = "0.01") {
  assert.notEqual(actualStr, null, `Esperava ${expectedStr}, mas recebeu null`);
  const diff = Decimal.from(actualStr!).sub(expectedStr).abs();
  assert.ok(
    diff.lte(maxDiffStr),
    `Diferença acima da tolerância (${maxDiffStr}): obtido=${actualStr}, esperado=${expectedStr} (diff=${diff.toCanonicalString()})`
  );
}

// ============================================================================
// 1. OS 7 CASOS REAIS OBRIGATÓRIOS DA PLANILHA (SEÇÃO 9 — PREÇO → MARGEM)
// ============================================================================

const OFFICIAL_SPREADSHEET_CASES = [
  {
    slug: "dropshipping",
    costRs: "129.00",
    ipiPctPoints: "0",
    priceRs: "199.00",
    commissionPctPoints: "11.5",
    shippingRs: "6.75",
    expectedNetRevenue: "113.70",
    expectedMarginRs: "1.31",
    expectedMarginPct: "1.16",
  },
  {
    slug: "nacional_revenda",
    costRs: "58.24",
    ipiPctPoints: "0",
    priceRs: "164.90",
    commissionPctPoints: "11.5",
    shippingRs: "20.45",
    expectedNetRevenue: "84.66",
    expectedMarginRs: "38.15",
    expectedMarginPct: "45.06",
  },
  {
    slug: "simples_nacional",
    costRs: "138.47",
    ipiPctPoints: "9.75",
    priceRs: "293.07",
    commissionPctPoints: "11.5",
    shippingRs: "26.25",
    expectedNetRevenue: "172.98",
    expectedMarginRs: "33.82",
    expectedMarginPct: "19.55",
  },
  {
    slug: "importado_por_terceiro",
    costRs: "449.68",
    ipiPctPoints: "0",
    priceRs: "789.00",
    commissionPctPoints: "11.5",
    shippingRs: "57.28",
    expectedNetRevenue: "461.09",
    expectedMarginRs: "69.33",
    expectedMarginPct: "15.04",
  },
  {
    slug: "cs_fabricado_sem_ppb",
    costRs: "138.47",
    ipiPctPoints: "0",
    priceRs: "322.37",
    commissionPctPoints: "16.5",
    shippingRs: "26.25",
    expectedNetRevenue: "153.08",
    expectedMarginRs: "14.61",
    expectedMarginPct: "9.54",
  },
  {
    slug: "cs_importado",
    costRs: "15.76",
    ipiPctPoints: "3.25",
    priceRs: "48.80",
    commissionPctPoints: "11.5",
    shippingRs: "8.25",
    expectedNetRevenue: "28.69",
    expectedMarginRs: "12.93",
    expectedMarginPct: "45.06",
  },
  {
    slug: "painel_solar_importado",
    costRs: "931.36",
    ipiPctPoints: "0",
    priceRs: "1545.00",
    commissionPctPoints: "11.5",
    shippingRs: "126.40",
    expectedNetRevenue: "1098.01",
    expectedMarginRs: "166.65",
    expectedMarginPct: "15.18",
  },
] as const;

test("Seção 9: motor reproduz exatamente os 7 casos reais da planilha no sentido Preço → Margem", () => {
  assert.equal(SEED_PRICING_PROFILES.length, 7);

  for (const tc of OFFICIAL_SPREADSHEET_CASES) {
    const profile = getSeedProfileBySlug(tc.slug);
    assert.ok(profile, `Perfil seed "${tc.slug}" deve existir`);

    const res = calculatePriceToMargin({
      profile,
      priceRs: tc.priceRs,
      skuCost: {
        costRs: tc.costRs,
        ipiPctPoints: tc.ipiPctPoints,
      },
      marketplace: {
        commissionPctPoints: tc.commissionPctPoints,
        fixedFeeRs: "0",
        sellerShippingRs: tc.shippingRs,
        marketplaceRebateRs: "0",
      },
    });

    assert.equal(res.status, "ok", `Caso ${tc.slug} deveria calcular sem pendência`);
    if (res.status !== "ok") continue;

    assert.equal(res.isLoss, false);
    assertWithinTolerance(res.netRevenueRs, tc.expectedNetRevenue, "0.01");
    assertWithinTolerance(res.marginRs, tc.expectedMarginRs, "0.01");
    assertWithinTolerance(res.marginPctOnNetRevenue, tc.expectedMarginPct, "0.01");
    assert.ok(res.breakdown.length >= 10, "Demonstrativo linha a linha completo deve existir");
  }
});

test("Seção 9: cálculo reverso (Margem → Preço) reproduz Nacional Revenda (164,90), CS importado (48,80), CS Fabricado (322,37) e round-trip exato nos 7 perfis", () => {
  // 1. Os 3 casos reversos explícitos da Seção 9 a partir da margem arredondada em 2 casas (tolerância R$ 0,01)
  const explicitReverseCases = [
    { slug: "nacional_revenda", targetPct: "45.06", expectedPrice: "164.90" },
    { slug: "cs_importado", targetPct: "45.06", expectedPrice: "48.80" },
    { slug: "cs_fabricado_sem_ppb", targetPct: "9.54", expectedPrice: "322.37" },
  ] as const;

  for (const rc of explicitReverseCases) {
    const tc = OFFICIAL_SPREADSHEET_CASES.find((c) => c.slug === rc.slug)!;
    const profile = getSeedProfileBySlug(rc.slug)!;
    const rev = calculateMarginToPrice({
      profile,
      targetMarginPctPoints: rc.targetPct,
      skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
      marketplace: {
        commissionPctPoints: tc.commissionPctPoints,
        fixedFeeRs: "0",
        sellerShippingRs: tc.shippingRs,
        marketplaceRebateRs: "0",
      },
      psychologicalRounding: "none",
    });

    assert.equal(rev.status, "ok");
    if (rev.status === "ok") {
      assertWithinTolerance(rev.exactPriceRs, rc.expectedPrice, "0.01");
      assertWithinTolerance(
        rev.realMarginAtSuggestedPrice.marginPctOnNetRevenue,
        rc.targetPct,
        "0.01"
      );
    }
  }

  // 2. Identidade algébrica round-trip (Preço -> Margem exata -> Preço) em todos os 7 perfis (tolerância R$ 0,01)
  for (const tc of OFFICIAL_SPREADSHEET_CASES) {
    const profile = getSeedProfileBySlug(tc.slug)!;
    const fwd = calculatePriceToMargin({
      profile,
      priceRs: tc.priceRs,
      skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
      marketplace: {
        commissionPctPoints: tc.commissionPctPoints,
        fixedFeeRs: "0",
        sellerShippingRs: tc.shippingRs,
      },
    });
    assert.equal(fwd.status, "ok");
    if (fwd.status !== "ok") continue;

    // Margem exata de alta precisão (6 casas) deve inverter de volta ao preço original no centavo exato
    const exactMarginPct6 = fwd.intermediateSteps.margem_rs
      .div(fwd.intermediateSteps.receita_liquida)
      .toPctPoints()
      .toFixed(6);

    const rev = calculateMarginToPrice({
      profile,
      targetMarginPctPoints: exactMarginPct6,
      skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
      marketplace: {
        commissionPctPoints: tc.commissionPctPoints,
        fixedFeeRs: "0",
        sellerShippingRs: tc.shippingRs,
      },
    });

    assert.equal(rev.status, "ok");
    if (rev.status === "ok") {
      assertWithinTolerance(rev.exactPriceRs, tc.priceRs, "0.01");
    }
  }
});

// ============================================================================
// 2. ARITMÉTICA DECIMAL BIGINT (ZERO FLOAT BINÁRIO & ARREDONDAMENTOS)
// ============================================================================

test("Decimal BigInt elimina erro de float binário (0.1 + 0.2 === 0.3) e aplica modos de arredondamento e formatação pt-BR", () => {
  const sum = Decimal.from("0.1").add("0.2");
  assert.ok(sum.eq("0.3"));
  assert.equal(sum.toCanonicalString(), "0.3");

  // HALF_UP vs HALF_EVEN (ABNT)
  assert.equal(Decimal.from("2.345").toFixed(2, "HALF_UP"), "2.35");
  assert.equal(Decimal.from("2.345").toFixed(2, "HALF_EVEN"), "2.34");
  assert.equal(Decimal.from("2.355").toFixed(2, "HALF_EVEN"), "2.36");
  assert.equal(Decimal.from("-2.345").toFixed(2, "HALF_UP"), "-2.35");
  assert.equal(Decimal.from("2.349").toFixed(2, "TRUNC"), "2.34");
  assert.equal(Decimal.from("2.341").toFixed(2, "CEIL"), "2.35");
  assert.equal(Decimal.from("-2.341").toFixed(2, "FLOOR"), "-2.35");

  // Parsing e formatação pt-BR
  const parsed = Decimal.parsePtBr("R$ 1.545,00");
  assert.equal(parsed.toFixed(2), "1545.00");
  assert.equal(parsed.formatBRL(), "R$ 1.545,00");
  assert.equal(Decimal.from("0.4506").formatRatioAsPct(), "45,06%");

  // Divisão por zero lança erro tipado
  assert.throws(
    () => Decimal.from("10").div("0"),
    (err: unknown) => err instanceof DecimalError && err.code === "DIVISION_BY_ZERO"
  );

  // Arredondamento psicológico (,90) e recálculo da margem real
  assert.equal(
    applyPsychologicalPriceRounding(Decimal.from("114.55"), "cents_90_up").toFixed(2),
    "114.90"
  );
  assert.equal(
    applyPsychologicalPriceRounding(Decimal.from("114.95"), "cents_90_up").toFixed(2),
    "115.90"
  );
  assert.equal(
    applyPsychologicalPriceRounding(Decimal.from("114.95"), "cents_90_nearest").toFixed(2),
    "114.90"
  );

  const profile = getSeedProfileBySlug("nacional_revenda")!;
  const rev90 = calculateMarginToPrice({
    profile,
    targetMarginPctPoints: "44.00",
    skuCost: { costRs: "58.24", ipiPctPoints: "0" },
    marketplace: { commissionPctPoints: "11.5", sellerShippingRs: "20.45" },
    psychologicalRounding: "cents_90_up",
  });
  assert.equal(rev90.status, "ok");
  if (rev90.status === "ok") {
    assert.ok(rev90.suggestedPriceRs.endsWith(".90"));
    assert.ok(
      Decimal.from(rev90.realMarginAtSuggestedPrice.marginPctOnNetRevenue!).gte("44.00")
    );
  }
});

// ============================================================================
// 3. FÓRMULAS AST PADRÃO, EDITOR CUSTOMIZADO, SEGURANÇA E SOLVER REVERSO
// ============================================================================

test("Fórmulas AST seed reproduzem 1:1 os 7 casos oficiais e o solver numérico reverso converge sem fórmula analítica", () => {
  for (const formula of SEED_PRICING_FORMULAS) {
    const validation = validateFormulaDefinition(formula);
    assert.equal(validation.valid, true, `Fórmula seed ${formula.slug} deve ser válida`);
  }

  for (const tc of OFFICIAL_SPREADSHEET_CASES) {
    const profile = getSeedProfileBySlug(tc.slug)!;
    const formulaSlug =
      profile.family === "ttd_478"
        ? "ttd_478_padrao"
        : tc.slug === "cs_fabricado_sem_ppb"
        ? "cs_fabricado_padrao"
        : "cs_importado_padrao";
    const astFormula = getSeedFormulaBySlug(formulaSlug)!;

    const fwdAst = calculatePriceToMargin({
      profile,
      customFormula: astFormula,
      priceRs: tc.priceRs,
      skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
      marketplace: { commissionPctPoints: tc.commissionPctPoints, sellerShippingRs: tc.shippingRs },
    });

    assert.equal(fwdAst.status, "ok");
    if (fwdAst.status === "ok") {
      assertWithinTolerance(fwdAst.netRevenueRs, tc.expectedNetRevenue, "0.01");
      assertWithinTolerance(fwdAst.marginRs, tc.expectedMarginRs, "0.01");
      assertWithinTolerance(fwdAst.marginPctOnNetRevenue, tc.expectedMarginPct, "0.01");
    }

    // Remove `reversePriceExpression` para provar que o solver numérico puro converge sozinho!
    const formulaWithoutAnalyticalReverse: PricingFormulaDefinition = {
      ...astFormula,
      reversePriceExpression: null,
    };

    const exactPct6 =
      fwdAst.status === "ok"
        ? fwdAst.intermediateSteps.margem_rs
            .div(fwdAst.intermediateSteps.receita_liquida)
            .toPctPoints()
            .toFixed(6)
        : tc.expectedMarginPct;

    const revNumerical = calculateMarginToPrice({
      profile,
      customFormula: formulaWithoutAnalyticalReverse,
      targetMarginPctPoints: exactPct6,
      skuCost: { costRs: tc.costRs, ipiPctPoints: tc.ipiPctPoints },
      marketplace: { commissionPctPoints: tc.commissionPctPoints, sellerShippingRs: tc.shippingRs },
    });

    assert.equal(revNumerical.status, "ok");
    if (revNumerical.status === "ok") {
      assert.equal(revNumerical.solverMethod, "numerical_secant_bisection");
      assertWithinTolerance(revNumerical.exactPriceRs, tc.priceRs, "0.01");
    }
  }
});

test("Solver reverso trata fórmulas customizadas com condicional if() descontínua e avisa sobre fórmulas não-monotônicas", () => {
  const profile = getSeedProfileBySlug("painel_solar_importado")!;
  // Fórmula customizada com degrau descontínuo: sobretaxa fixa de R$ 35 quando preco >= 100
  const piecewiseNonMonotonicFormula: PricingFormulaDefinition = {
    id: "custom-piecewise-v1",
    slug: "custom_piecewise",
    name: "Fórmula com sobretaxa acima de R$ 100",
    versionNumber: 1,
    status: "published",
    isSystemDefault: false,
    steps: [
      {
        id: "imposto_venda",
        label: "Imposto + sobretaxa degrau",
        expression: "preco * 0.10 + if(preco >= 100, 35, 0)",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "receita_liquida",
        label: "Receita líquida",
        expression: "preco - imposto_venda - preco * taxa_marketplace - frete_vendedor",
        unit: "BRL",
        category: "net_revenue",
      },
      {
        id: "margem_rs",
        label: "Margem R$",
        expression: "receita_liquida - custo",
        unit: "BRL",
        category: "margin",
      },
      {
        id: "margem_pct",
        label: "Margem %",
        expression: "if(receita_liquida > 0, margem_rs / receita_liquida, 0)",
        unit: "RATIO",
        category: "margin",
      },
    ],
    outputs: {
      custo_base: "custo",
      imposto_venda: "imposto_venda",
      receita_liquida: "receita_liquida",
      margem_rs: "margem_rs",
      margem_pct: "margem_pct",
    },
    reversePriceExpression: null,
  };

  assert.equal(validateFormulaDefinition(piecewiseNonMonotonicFormula).valid, true);

  const solved = calculateMarginToPrice({
    profile,
    customFormula: piecewiseNonMonotonicFormula,
    targetMarginPctPoints: "25.00",
    skuCost: { costRs: "70.00", ipiPctPoints: "0" },
    marketplace: { commissionPctPoints: "10.00", sellerShippingRs: "0" },
  });

  assert.equal(solved.status, "ok");
  if (solved.status === "ok") {
    assert.equal(solved.solverMethod, "numerical_secant_bisection");
    assert.ok(
      solved.warnings.some((w) => w.code === "CUSTOM_FORMULA_NON_MONOTONIC"),
      "Deve avisar quando a fórmula customizada for não-monotônica"
    );
    assertWithinTolerance(
      solved.realMarginAtSuggestedPrice.marginPctOnNetRevenue,
      "25.00",
      "0.02"
    );
  }
});

test("Parser AST bloqueia código malicioso, sintaxe inválida, variável desconhecida, ciclo DAG, divisão por zero e mistura de unidades", () => {
  const baseOutputs = {
    custo_base: "custo",
    imposto_venda: "imp",
    receita_liquida: "rl",
    margem_rs: "mrs",
    margem_pct: "mpct",
  };

  // 1. Tentativa de injection / identificador proibido (`eval`, `process`, `constructor`)
  for (const attack of [
    "eval(1)",
    "process + 1",
    "constructor",
    "__proto__",
    "globalThis",
    "Function(1)",
  ]) {
    const res = validateFormulaDefinition({
      steps: [{ id: "imp", label: "Imp", expression: attack, unit: "BRL" }],
      outputs: baseOutputs,
    });
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === "FORBIDDEN_IDENTIFIER"));
  }

  // 2. Erro de sintaxe e função desconhecida
  const syntaxInvalid = validateFormulaDefinition({
    steps: [{ id: "imp", label: "Imp", expression: "preco * (1 + ", unit: "BRL" }],
    outputs: baseOutputs,
  });
  assert.equal(syntaxInvalid.valid, false);
  assert.ok(syntaxInvalid.issues.some((i) => i.code === "SYNTAX_ERROR"));

  const unknownFn = validateFormulaDefinition({
    steps: [{ id: "imp", label: "Imp", expression: "sqrt(preco)", unit: "BRL" }],
    outputs: baseOutputs,
  });
  assert.equal(unknownFn.valid, false);
  assert.ok(unknownFn.issues.some((i) => i.code === "UNKNOWN_FUNCTION"));

  // 3. Variável desconhecida
  const unknownVar = validateFormulaDefinition({
    steps: [{ id: "imp", label: "Imp", expression: "preco * aliquota_fantasma", unit: "BRL" }],
    outputs: baseOutputs,
  });
  assert.equal(unknownVar.valid, false);
  assert.ok(unknownVar.issues.some((i) => i.code === "UNKNOWN_VARIABLE"));

  // 4. Referência circular entre passos intermediários (`a -> b -> a`)
  const circular = validateFormulaDefinition({
    steps: [
      { id: "passo_a", label: "A", expression: "passo_b + custo", unit: "BRL" },
      { id: "passo_b", label: "B", expression: "passo_a + preco", unit: "BRL" },
      { id: "imp", label: "Imp", expression: "passo_a", unit: "BRL" },
      { id: "rl", label: "RL", expression: "preco - imp", unit: "BRL" },
      { id: "mrs", label: "M", expression: "rl - custo", unit: "BRL" },
      { id: "mpct", label: "M%", expression: "if(rl > 0, mrs / rl, 0)", unit: "RATIO" },
    ],
    outputs: baseOutputs,
  });
  assert.equal(circular.valid, false);
  assert.ok(circular.issues.some((i) => i.code === "CIRCULAR_DEPENDENCY"));

  // 5. Divisão literal por zero (`preco / (1 - 1)`) e incoerência dimensional (`custo + ipi_entrada`)
  const divZeroAndUnits = validateFormulaDefinition({
    steps: [
      { id: "imp", label: "Imp", expression: "preco / (1 - 1)", unit: "BRL" },
      { id: "rl", label: "RL", expression: "custo + ipi_entrada", unit: "BRL" },
      { id: "mrs", label: "M", expression: "rl - custo", unit: "BRL" },
      { id: "mpct", label: "M%", expression: "mrs / rl", unit: "RATIO" },
    ],
    outputs: baseOutputs,
  });
  assert.equal(divZeroAndUnits.valid, false);
  assert.ok(
    divZeroAndUnits.issues.some(
      (i) => i.code === "POTENTIAL_DIVISION_BY_ZERO" && i.severity === "error"
    )
  );
  assert.ok(divZeroAndUnits.issues.some((i) => i.code === "UNIT_MISMATCH"));
  // `mrs / rl` sem `if(rl > 0, ...)` também emite warning de divisão dinâmica não protegida
  assert.ok(
    divZeroAndUnits.issues.some(
      (i) => i.code === "POTENTIAL_DIVISION_BY_ZERO" && i.severity === "warning"
    )
  );
});

// ============================================================================
// 4. MUDANÇA DE FAIXA DE TAXA FIXA / FRETE E FRONTEIRA DE R$ 79,00 NO REVERSO
// ============================================================================

test("Cálculo reverso detecta mudança de faixa no ML (< R$ 79 com taxa fixa R$ 6 -> >= R$ 79 com frete grátis) e recalcula até estabilizar", () => {
  const profile = getSeedProfileBySlug("nacional_revenda")!;
  const feeRules = createDefaultSeedMarketplaceFeeRules().mercadolivre;

  // Anúncio hoje está a R$ 69,90 (< 79: taxa fixa R$ 6,00, frete vendedor R$ 0,00).
  // Ao pedir margem de 30% com custo R$ 45,00, o preço sai de < 79 e cruza para >= 79 (entra frete grátis!).
  const rev = calculateMarginToPrice({
    profile,
    targetMarginPctPoints: "30.00",
    currentListingPriceRs: "69.90",
    skuCost: { costRs: "45.00", ipiPctPoints: "0" },
    marketplace: {
      commissionPctPoints: "11.5",
      fixedFeeRs: "6.00",
      sellerShippingRs: "0.00",
      freeShipping: false,
    },
    feeRuleSet: feeRules,
  });

  assert.equal(rev.status, "ok");
  if (rev.status === "ok") {
    assert.ok(rev.bandChange !== null, "Deveria registrar mudança de faixa");
    assert.equal(rev.bandChange?.previousFixedFeeRs, "6.00");
    assert.equal(rev.bandChange?.newFixedFeeRs, "0.00");
    assert.ok(Decimal.from(rev.bandChange!.newShippingRs).gt("0"));
    assert.ok(rev.warnings.some((w) => w.code === "FEE_OR_SHIPPING_BAND_CHANGED"));
    assertWithinTolerance(
      rev.realMarginAtSuggestedPrice.marginPctOnNetRevenue,
      "30.00",
      "0.02"
    );
  }
});

test("Cálculo reverso resolve oscilação de fronteira entre faixas vizinhas sem entrar em loop infinito", () => {
  const profile = getSeedProfileBySlug("painel_solar_importado")!;
  // Regra onde < R$ 79 cobra R$ 15 de taxa fixa e >= R$ 79 cobra R$ 0 de taxa fixa e R$ 0 de frete:
  // Com custo R$ 55 e margem 15%: em < 79 pediria ~R$ 89,90 (fora de < 79), e em >= 79 pediria ~R$ 72,80 (fora de >= 79).
  // O estabilizador deve convergir no piso R$ 79,00!
  const oscillatingRule = {
    id: "custom-oscillating",
    platform: "mercadolivre" as const,
    name: "Regra com degrau de taxa fixa",
    origin: "profile_default" as const,
    tiers: [
      {
        id: "tier-low",
        label: "Abaixo de R$ 79",
        minPrice: "0.01",
        maxPrice: "79.00",
        fixedFeeRs: "15.00",
        sellerShippingRs: "0.00",
      },
      {
        id: "tier-high",
        label: "A partir de R$ 79",
        minPrice: "79.00",
        maxPrice: null,
        fixedFeeRs: "0.00",
        sellerShippingRs: "0.00",
      },
    ],
  };

  // Com custo R$ 50 e margem 15%: em < 79 (taxa fixa R$ 15) pediria ~R$ 93,15 (fora de < 79),
  // e em >= 79 (sem taxa fixa) pediria ~R$ 74,23 (fora de >= 79 -> oscilação real!).
  // O estabilizador deve convergir exatamente no piso R$ 79,00!
  const rev = calculateMarginToPrice({
    profile,
    targetMarginPctPoints: "15.00",
    currentListingPriceRs: "65.00",
    skuCost: { costRs: "50.00", ipiPctPoints: "0" },
    marketplace: {
      commissionPctPoints: "11.5",
      fixedFeeRs: "15.00",
      sellerShippingRs: "0.00",
    },
    feeRuleSet: oscillatingRule,
  });

  assert.equal(rev.status, "ok");
  if (rev.status === "ok") {
    assert.equal(rev.exactPriceRs, "79.00");
    assert.equal(rev.bandChange?.oscillationResolvedAtBoundary, true);
    assert.ok(Decimal.from(rev.exactForward.marginPctOnNetRevenue!).gte("15.00"));
  }
});

// ============================================================================
// 5. MARGEM IMPOSSÍVEL, RECEITA NEGATIVA (SEM % ABSURDO) E PENDÊNCIAS
// ============================================================================

test("Validações críticas: margem impossível, receita líquida <= 0 (sem % explosivo/#DIV/0!) e custo/IPI ausentes como pendência", () => {
  const profile = getSeedProfileBySlug("dropshipping")!;

  // 1. Margem desejada >= 100%
  const imp100 = calculateMarginToPrice({
    profile,
    targetMarginPctPoints: "100",
    skuCost: { costRs: "50.00", ipiPctPoints: "0" },
    marketplace: { commissionPctPoints: "11.5" },
  });
  assert.equal(imp100.status, "impossible");

  // 2. Denominador <= 0 (taxa + impostos >= 100%)
  const impDenom = calculateMarginToPrice({
    profile,
    targetMarginPctPoints: "15",
    skuCost: { costRs: "50.00", ipiPctPoints: "0" },
    marketplace: { commissionPctPoints: "85.0" },
  });
  assert.equal(impDenom.status, "impossible");
  if (impDenom.status === "impossible") {
    assert.equal(impDenom.reasonCode, "NON_POSITIVE_DENOMINATOR");
  }

  // 3. Receita líquida <= 0 => isLoss = true e marginPctOnNetRevenue = null (nunca mostra 1.848% ou #DIV/0!)
  const lossRes = calculatePriceToMargin({
    profile,
    priceRs: "20.00",
    skuCost: { costRs: "50.00", ipiPctPoints: "0" },
    marketplace: {
      commissionPctPoints: "16.5",
      fixedFeeRs: "6.00",
      sellerShippingRs: "18.00",
    },
  });
  assert.equal(lossRes.status, "ok");
  if (lossRes.status === "ok") {
    assert.equal(lossRes.isLoss, true);
    assert.equal(lossRes.marginPctOnNetRevenue, null);
    assert.equal(lossRes.marginPctOnPrice, null);
    assert.ok(lossRes.warnings.some((w) => w.code === "LOSS_NET_REVENUE_NON_POSITIVE"));
  }

  // 4. Custo ausente, IPI ausente ou Perfil ausente => status "pending" (nunca margem zero!)
  const noCost = calculatePriceToMargin({
    profile,
    priceRs: "199.00",
    skuCost: { costRs: null, ipiPctPoints: "0" },
    marketplace: { commissionPctPoints: "11.5" },
  });
  assert.equal(noCost.status, "pending");
  if (noCost.status === "pending") {
    assert.deepEqual(noCost.pendingReasons, ["MISSING_COST"]);
  }

  const noIpi = calculatePriceToMargin({
    profile,
    priceRs: "199.00",
    skuCost: { costRs: "100.00", ipiPctPoints: null },
    marketplace: { commissionPctPoints: "11.5" },
  });
  assert.equal(noIpi.status, "pending");
  if (noIpi.status === "pending") {
    assert.deepEqual(noIpi.pendingReasons, ["MISSING_IPI"]);
  }

  const noProfile = calculatePriceToMargin({
    profile: null,
    priceRs: "199.00",
    skuCost: { costRs: "100.00", ipiPctPoints: "0" },
    marketplace: { commissionPctPoints: "11.5" },
  });
  assert.equal(noProfile.status, "pending");
});

// ============================================================================
// 6. VERSIONAMENTO IMUTÁVEL DE PERFIS/FÓRMULAS E SNAPSHOTS
// ============================================================================

test("Publicar nova versão de um perfil ou duplicar perfil não altera simulações salvas na versão anterior", () => {
  const v1 = getSeedProfileBySlug("nacional_revenda")!;
  const duplicated = duplicatePricingProfile(v1, {
    id: "custom-profile-1",
    slug: "revenda_especial",
    name: "Revenda Especial",
  });
  assert.equal(duplicated.isSystemDefault, false);
  assert.equal(duplicated.versionNumber, 1);

  const skuCost = { costRs: "58.24", ipiPctPoints: "0" };
  const mkt = { commissionPctPoints: "11.5", sellerShippingRs: "20.45" };

  const resV1 = calculatePriceToMargin({
    profile: duplicated,
    priceRs: "164.90",
    skuCost,
    marketplace: mkt,
  });
  assert.equal(resV1.status, "ok");
  if (resV1.status !== "ok") return;

  const savedSnapshot = createImmutableSimulationSnapshot({
    canonicalListingKey: "mercadolivre:123:MLB999:root",
    profile: duplicated,
    mode: "price_to_margin",
    inputs: { priceRs: "164.90", skuCost, marketplace: mkt },
    forwardResult: resV1,
    savedAt: "2026-12-23T19:00:00.000Z",
  });

  // Edita parâmetros gerando v2 (aumenta Difal de 10% para 18%)
  const v2 = createNextProfileVersion(duplicated, {
    parameters: { difalMedia: "0.18" },
  });
  assert.equal(v2.versionNumber, 2);
  assert.equal(duplicated.versionNumber, 1);

  const resV2 = calculatePriceToMargin({
    profile: v2,
    priceRs: "164.90",
    skuCost,
    marketplace: mkt,
  });
  assert.equal(resV2.status, "ok");
  if (resV2.status !== "ok") return;

  assert.notEqual(resV2.marginRs, resV1.marginRs);

  // Simulação histórica salva continua reproduzindo exatamente os valores da v1 (R$ 38,15 / 45,06%)
  const replayed = replaySavedSimulationSnapshot(savedSnapshot);
  assert.equal(replayed.profileVersion, 1);
  assert.equal(replayed.marginRs, "38.15");
  assert.equal(replayed.marginPctOnNetRevenue, "45.06");
});

// ============================================================================
// 7. PRECEDÊNCIA DE CUSTO/IPI (SIMPLES, PPF, KIT BOM E DIVERGÊNCIA PROTHEUS)
// ============================================================================

test("Precedência de custo e IPI: produto simples, peça PPF, kit BOM ponderado e proteção de valor manual contra sobrescrita Protheus", () => {
  // 1. Valor manual nunca é sobrescrito pelo Protheus em silêncio e emite alerta de divergência
  const manualVsProtheus = resolveSkuCostAndIpi({
    ipiType: "entrada",
    pricingProductCost: {
      costAmount: "100.00",
      costSource: "manual",
      ipiPctPoints: "5.00",
      ipiSource: "manual",
      pendingProtheusCost: "112.50",
      pendingProtheusIpiPctPoints: "9.75",
    },
  });
  assert.equal(manualVsProtheus.costRs, "100");
  assert.equal(manualVsProtheus.ipiPctPoints, "5");
  assert.equal(manualVsProtheus.hasProtheusDivergence, true);
  assert.ok(
    manualVsProtheus.extraWarnings?.some((w) => w.code === "PROTHEUS_DIVERGENCE_PENDING")
  );

  // 2. Peça PPF com quantityPerSale = 2 (par de películas) usa computedTotalCost da bobina
  const ppfResolved = resolveSkuCostAndIpi({
    ipiType: "saida",
    quantityPerSale: "2",
    erpProduct: {
      productId: "p-ppf",
      sku: "PPF-FAROL",
      productType: "ppf_piece",
      usesPpfRoll: true,
      manualCost: "0",
      ppfCalculatedCost: "24.97",
      extraCost: "2.03",
      computedTotalCost: "27.00",
    },
    listingLevelManual: { ipiPctPoints: "0" },
  });
  assert.equal(ppfResolved.costRs, "54");
  assert.equal(ppfResolved.costOrigin, "erp_product_computed");

  // 3. Kit BOM na família CS (ipiType = 'saida') com IPIs mistos entre componentes => pondera pelo custo e alerta revisão
  const kitMixedCs = resolveSkuCostAndIpi({
    ipiType: "saida",
    erpProduct: {
      productId: "p-kit",
      sku: "KIT-CS-01",
      productType: "kit",
      usesPpfRoll: false,
      extraCost: "0",
      kitComponents: [
        {
          componentProductId: "c1",
          componentSku: "COMP-1",
          quantity: "1",
          unitCostRs: "60.00",
          ipiPctPoints: "10.00", // R$ 6,00
        },
        {
          componentProductId: "c2",
          componentSku: "COMP-2",
          quantity: "2",
          unitCostRs: "20.00", // R$ 40,00
          ipiPctPoints: "0.00", // R$ 0,00
        },
      ],
    },
  });
  // Custo total = 60 + 40 = R$ 100,00; IPI ponderado = 6 / 100 = 6%
  assert.equal(kitMixedCs.costRs, "100");
  assert.equal(kitMixedCs.ipiPctPoints, "6");
  assert.equal(kitMixedCs.ipiOrigin, "erp_kit_weighted");
  assert.ok(
    kitMixedCs.extraWarnings?.some((w) => w.code === "KIT_MIXED_OUTPUT_IPI_NEEDS_REVIEW")
  );
});

// ============================================================================
// 8. IDENTIDADE CANÔNICA, DEDUPLICAÇÃO ML, VARIAÇÃO SHOPEE E TAXA FIXA ML C/ PROMOÇÃO
// ============================================================================

test("Identidade externa estável deduplica ml_sale_options vs my_listings, marca variação Shopee pai-apenas como pendente e deriva taxa fixa ML em preço promocional", () => {
  // 1. Deduplicação estrita ML hierarquia vs espelho my_listings
  const idHierarchy = buildCanonicalListingIdentity({
    platform: "mercadolivre",
    sellerId: "159887",
    rawExternalId: "MLB-3492817263",
    sku: "SKU-01",
  });
  const idMirror = buildCanonicalListingIdentity({
    platform: "mercadolivre",
    sellerId: "159887",
    rawExternalId: "mlb3492817263",
    sku: "SKU-01",
  });
  assert.equal(idHierarchy.canonicalKey, "mercadolivre:159887:MLB3492817263:root");
  assert.equal(idHierarchy.canonicalKey, idMirror.canonicalKey);

  const deduped = deduplicateListingsByCanonicalIdentity([
    { identity: idMirror, sourceTable: "my_listings", payload: { from: "mirror" } },
    { identity: idHierarchy, sourceTable: "ml_sale_options", payload: { from: "hierarchy" } },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].payload.from, "hierarchy");

  // 2. Shopee com apenas item pai sincronizado via API V2 marca variationPendingSync = true
  const shopeeParentOnly = buildCanonicalListingIdentity({
    platform: "shopee",
    sellerId: "998877",
    rawExternalId: "998877.55443322",
    shopeeSourceHasOnlyParentItem: true,
  });
  assert.equal(shopeeParentOnly.canonicalKey, "shopee:998877:55443322:root");
  assert.equal(shopeeParentOnly.variationPendingSync, true);

  // 3. Seleção padrão pelo preço promocional ativo + alternância para preço cheio
  const promoSel = resolveListingPriceForSimulation({
    basePriceRs: "89.90",
    promoPriceRs: "59.90",
  });
  assert.equal(promoSel.selectedPriceRs, "59.90");
  assert.equal(promoSel.hasActivePromotion, true);
  assert.equal(promoSel.modeUsed, "active_promo");

  const fullSel = resolveListingPriceForSimulation({
    basePriceRs: "89.90",
    promoPriceRs: "59.90",
    preferMode: "base_full",
  });
  assert.equal(fullSel.selectedPriceRs, "89.90");
  assert.equal(fullSel.modeUsed, "base_full");

  // 4. Taxa fixa ML derivada sobre PREÇO PROMOCIONAL ATIVO (R$ 59,90 promo de R$ 89,90, 11,5% + R$ 6,00 = R$ 12,89)
  const mlDerivedPromo = deriveMlFixedFeeFromSyncedListing({
    activePriceRs: "59.90",
    saleFeeAmountRs: "12.89", // 59.90 * 0.115 = 6.8885 + 6.00 = 12.89
    saleFeePctPoints: "11.50",
    lastSyncedAt: "2026-12-23T18:00:00.000Z",
  });
  assert.equal(mlDerivedPromo.fixedFeeRs.value, "6.00");
  assert.equal(mlDerivedPromo.fixedFeeRs.origin, "ml_derived_estimate");
  assert.equal(mlDerivedPromo.fixedFeeRs.isEstimate, true);
  assert.ok(
    mlDerivedPromo.warnings.some((w) => w.code === "ML_DERIVED_FIXED_FEE_ESTIMATE")
  );

  // Filtra ruído de 1 centavo quando item promocional >= R$ 79 não tem taxa fixa (199.00 * 11.5% = 22.885 -> 22.89)
  const mlNoFixedNoise = deriveMlFixedFeeFromSyncedListing({
    activePriceRs: "199.00",
    saleFeeAmountRs: "22.89",
    saleFeePctPoints: "11.50",
  });
  assert.equal(mlNoFixedNoise.fixedFeeRs.value, "0.00");
  assert.equal(mlNoFixedNoise.warnings.length, 0);

  // 5. Shopee: regra configurável da loja rotulada como editável, mantendo média histórica apenas como referência
  const shopeeRules = createDefaultSeedMarketplaceFeeRules().shopee;
  const shopeeResolved = resolveShopeeListingFeesFromRule({
    activePriceRs: "79.90",
    storeRuleSet: shopeeRules,
    historicalOrdersRef: {
      ordersCount: 14,
      avgCommissionPctPoints: "18.40",
      avgShippingRs: "1.50",
    },
  });
  assert.equal(shopeeResolved.commissionPctPoints.value, "20.00");
  assert.equal(shopeeResolved.fixedFeeRs.value, "4.00");
  assert.equal(shopeeResolved.commissionPctPoints.origin, "shopee_store_rule");
  assert.ok(shopeeResolved.historicalReference?.label.includes("18,40%"));
});
