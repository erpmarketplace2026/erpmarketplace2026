import {
  applyPsychologicalPriceRounding,
  Decimal,
  type DecimalInput,
} from "./decimal";
import {
  compileValidatedFormula,
  evaluateCompiledFormula,
  solveCustomFormulaReversePrice,
} from "./formula-ast";
import type {
  BandChangeNotice,
  BreakdownLineItem,
  CalculationWarning,
  ForwardCalculatedResult,
  ForwardCalculationInput,
  ForwardCalculationResult,
  ForwardPendingResult,
  FormulaValueUnit,
  MarketplaceFeeInputs,
  MarketplaceFeeRuleSet,
  MarketplaceFeeTier,
  PendingReasonCode,
  PricingFormulaDefinition,
  PricingProfileDefinition,
  ReverseCalculationInput,
  ReverseCalculationResult,
  SavedSimulationSnapshot,
  SkuCostInputs,
  SourcedValue,
} from "./types";

const MAX_BAND_ITERATIONS = 12;

function computeShareOfPricePct(amount: Decimal, price: Decimal): string | null {
  if (price.lte(Decimal.ZERO)) return null;
  return amount.div(price).toPctPoints().toFixed(2);
}

function makeBrlLine(
  key: string,
  label: string,
  category: BreakdownLineItem["category"],
  amount: Decimal,
  price: Decimal,
  origin?: BreakdownLineItem["origin"]
): BreakdownLineItem {
  return {
    key,
    label,
    category,
    unit: "BRL",
    amount: amount.toFixed(2),
    formatted: amount.formatBRL(2),
    shareOfPricePct: computeShareOfPricePct(amount, price),
    origin,
  };
}

function checkPendingInputs(
  profile: PricingProfileDefinition | null | undefined,
  skuCost: SkuCostInputs
): ForwardPendingResult | null {
  const reasons: PendingReasonCode[] = [...(skuCost.extraPendingReasons ?? [])];
  const warnings: CalculationWarning[] = [...(skuCost.extraWarnings ?? [])];

  if (!profile) {
    reasons.push("MISSING_PROFILE");
  }

  if (skuCost.costRs === null || skuCost.costRs === undefined || String(skuCost.costRs).trim() === "") {
    if (!reasons.includes("KIT_COMPONENT_MISSING_COST")) {
      reasons.push("MISSING_COST");
    }
  } else {
    const parsedCost = Decimal.from(skuCost.costRs);
    if (parsedCost.lte(Decimal.ZERO) && !reasons.includes("KIT_COMPONENT_MISSING_COST")) {
      reasons.push("MISSING_COST");
    }
  }

  if (
    skuCost.ipiPctPoints === null ||
    skuCost.ipiPctPoints === undefined ||
    String(skuCost.ipiPctPoints).trim() === ""
  ) {
    if (!reasons.includes("KIT_COMPONENT_MISSING_IPI")) {
      reasons.push("MISSING_IPI");
    }
  } else {
    const parsedIpi = Decimal.from(skuCost.ipiPctPoints);
    if (parsedIpi.lt(Decimal.ZERO)) {
      reasons.push("MISSING_IPI");
    }
  }

  const uniqueReasons = Array.from(new Set(reasons));
  if (uniqueReasons.length === 0) {
    return null;
  }

  const labels: Record<PendingReasonCode, string> = {
    MISSING_PROFILE: "selecione um perfil de precificação",
    MISSING_COST: "informe o custo do produto/SKU",
    MISSING_IPI: "informe o IPI (%) do produto/SKU (use 0% se isento)",
    KIT_COMPONENT_MISSING_COST: "um ou mais componentes do kit estão sem custo cadastrado",
    KIT_COMPONENT_MISSING_IPI: "um ou mais componentes do kit estão sem IPI definido",
    VARIATION_GRANULARITY_PENDING: "variações pendentes de detalhamento",
  };

  return {
    status: "pending",
    pendingReasons: uniqueReasons,
    warnings,
    message: `Pendência de precificação: ${uniqueReasons.map((r) => labels[r]).join("; ")}.`,
  };
}

function buildMarketplaceWarnings(
  input: Pick<
    ForwardCalculationInput,
    "marketplace" | "priceMode" | "baseFullPriceRs" | "priceRs" | "staleThresholdHours" | "nowIso"
  >,
  existing: CalculationWarning[]
): CalculationWarning[] {
  const warnings = [...existing];
  const m = input.marketplace;

  if (m.fixedFeeOrigin === "ml_derived_estimate" && Decimal.from(m.fixedFeeRs ?? "0").gt(Decimal.ZERO)) {
    if (!warnings.some((w) => w.code === "ML_DERIVED_FIXED_FEE_ESTIMATE")) {
      warnings.push({
        code: "ML_DERIVED_FIXED_FEE_ESTIMATE",
        severity: "info",
        message: "Taxa fixa do Mercado Livre derivada por estimativa da tarifa total sincronizada.",
      });
    }
  }

  if (m.commissionOrigin === "shopee_store_rule" || m.fixedFeeOrigin === "shopee_store_rule") {
    if (!warnings.some((w) => w.code === "SHOPEE_RULE_FEE_ESTIMATE")) {
      warnings.push({
        code: "SHOPEE_RULE_FEE_ESTIMATE",
        severity: "info",
        message: "Taxas da Shopee baseadas na regra configurável da loja (editável na simulação).",
      });
    }
  }

  if (
    input.priceMode === "active_promo" &&
    input.baseFullPriceRs !== null &&
    input.baseFullPriceRs !== undefined
  ) {
    const baseP = Decimal.from(input.baseFullPriceRs);
    const curP = Decimal.from(input.priceRs);
    if (curP.lt(baseP)) {
      warnings.push({
        code: "PROMO_PRICE_ACTIVE",
        severity: "info",
        message: `Cálculo realizado sobre o preço promocional ativo (${curP.formatBRL()}). Preço cheio original: ${baseP.formatBRL()}.`,
      });
    }
  }

  const thresholdHours = input.staleThresholdHours ?? 48;
  if (m.lastSyncedAt) {
    const syncedMs = Date.parse(m.lastSyncedAt);
    const nowMs = input.nowIso ? Date.parse(input.nowIso) : Date.now();
    if (Number.isFinite(syncedMs) && Number.isFinite(nowMs)) {
      const ageHours = (nowMs - syncedMs) / (1000 * 60 * 60);
      if (ageHours > thresholdHours) {
        warnings.push({
          code: "STALE_MARKETPLACE_DATA",
          severity: "warning",
          message: `Os dados de tarifa/frete do anúncio foram sincronizados há ${Math.floor(
            ageHours
          )}h. Recomenda-se revisar ou atualizar.`,
        });
      }
    }
  }

  return warnings;
}

function buildInputSnapshot(
  price: Decimal,
  skuCost: SkuCostInputs,
  marketplace: MarketplaceFeeInputs
): Record<string, SourcedValue<string>> {
  const cost = Decimal.from(skuCost.costRs ?? "0");
  const ipi = Decimal.from(skuCost.ipiPctPoints ?? "0");
  const comm = Decimal.from(marketplace.commissionPctPoints);
  const fixed = Decimal.from(marketplace.fixedFeeRs ?? "0");
  const ship = Decimal.from(marketplace.sellerShippingRs ?? "0");
  const rebate = Decimal.from(marketplace.marketplaceRebateRs ?? "0");

  return {
    priceRs: {
      value: price.toFixed(2),
      origin: "api_ml",
      updatedAt: marketplace.lastSyncedAt ?? null,
    },
    costRs: {
      value: cost.toFixed(2),
      origin: skuCost.costOrigin ?? "manual",
      updatedAt: skuCost.costUpdatedAt ?? null,
    },
    ipiPctPoints: {
      value: ipi.toFixed(2),
      origin: skuCost.ipiOrigin ?? "manual",
      updatedAt: skuCost.ipiUpdatedAt ?? null,
    },
    commissionPctPoints: {
      value: comm.toFixed(2),
      origin: marketplace.commissionOrigin ?? "api_ml",
      updatedAt: marketplace.commissionUpdatedAt ?? marketplace.lastSyncedAt ?? null,
      isEstimate: marketplace.commissionOrigin === "shopee_store_rule",
    },
    fixedFeeRs: {
      value: fixed.toFixed(2),
      origin: marketplace.fixedFeeOrigin ?? "profile_default",
      updatedAt: marketplace.lastSyncedAt ?? null,
      isEstimate:
        marketplace.fixedFeeOrigin === "ml_derived_estimate" ||
        marketplace.fixedFeeOrigin === "shopee_store_rule",
    },
    sellerShippingRs: {
      value: ship.toFixed(2),
      origin: marketplace.shippingOrigin ?? "api_ml",
      updatedAt: marketplace.lastSyncedAt ?? null,
    },
    marketplaceRebateRs: {
      value: rebate.toFixed(2),
      origin: marketplace.rebateOrigin ?? "manual",
      updatedAt: null,
    },
  };
}

function buildCustomFormulaBaseEnv(
  profile: PricingProfileDefinition,
  custo: Decimal,
  ipiRatio: Decimal,
  preco: Decimal,
  taxaMktRatio: Decimal,
  taxaFixaRs: Decimal,
  freteVendedorRs: Decimal,
  retornoRs: Decimal
): Map<string, Decimal> {
  const p = profile.parameters;
  const pisEnt = Decimal.from(p.pisCofinsEntrada);
  const pisVen = Decimal.from(p.pisCofinsVenda);
  const icmsEnt = Decimal.from(p.icmsEntrada);
  const icmsVen = Decimal.from(p.icmsVenda);
  const credPres = Decimal.from(p.creditoPresumidoIcms ?? "0");
  const difal = Decimal.from(p.difalMedia);

  const ipiEnt = profile.ipiType === "entrada" ? ipiRatio : Decimal.ZERO;
  const ipiSai = profile.ipiType === "saida" ? ipiRatio : Decimal.ZERO;

  const env = new Map<string, Decimal>([
    ["custo", custo],
    ["preco", preco],
    ["taxa_fixa_rs", taxaFixaRs],
    ["taxa_fixa", taxaFixaRs],
    ["frete_vendedor", freteVendedorRs],
    ["frete", freteVendedorRs],
    ["retorno_marketplace_rs", retornoRs],
    ["retorno", retornoRs],
    ["ipi_entrada", ipiEnt],
    ["ipi_saida", ipiSai],
    ["taxa_marketplace", taxaMktRatio],
    ["pis_cofins", pisVen],
    ["pis_cofins_entrada", pisEnt],
    ["pis_cofins_venda", pisVen],
    ["icms_entrada", icmsEnt],
    ["icms_venda", icmsVen],
    ["icms", icmsVen],
    ["credito_presumido", credPres],
    ["difal_media", difal],
  ]);

  if (p.customParams) {
    for (const [key, param] of Object.entries(p.customParams)) {
      env.set(key.trim().toLowerCase(), Decimal.from(param.value));
    }
  }

  return env;
}

function extractCustomParamUnits(
  profile: PricingProfileDefinition
): Record<string, FormulaValueUnit> | undefined {
  if (!profile.parameters.customParams) return undefined;
  const units: Record<string, FormulaValueUnit> = {};
  for (const [k, v] of Object.entries(profile.parameters.customParams)) {
    units[k.trim().toLowerCase()] = v.unit;
  }
  return units;
}

/**
 * Sentido 1 (`Preço → Margem`):
 * Calcula o demonstrativo linha a linha, receita líquida, margem R$ e margem % (sobre receita líquida
 * como principal e sobre preço como secundária rotulada) usando aritmética decimal `BigInt`.
 */
export function calculatePriceToMargin(
  input: ForwardCalculationInput
): ForwardCalculationResult {
  const pending = checkPendingInputs(input.profile, input.skuCost);
  if (pending) {
    return pending;
  }

  const profile = input.profile!;
  const preco = Decimal.from(input.priceRs);
  const custo = Decimal.from(input.skuCost.costRs!);
  const ipiRatio = Decimal.fromPctPoints(input.skuCost.ipiPctPoints!);

  const taxaMktRatio = Decimal.fromPctPoints(input.marketplace.commissionPctPoints);
  const taxaFixaRs = Decimal.from(input.marketplace.fixedFeeRs ?? "0");
  const freteVendedorRs = Decimal.from(input.marketplace.sellerShippingRs ?? "0");
  const retornoRs = Decimal.from(input.marketplace.marketplaceRebateRs ?? "0");

  const warnings = buildMarketplaceWarnings(input, [...(input.skuCost.extraWarnings ?? [])]);
  const intermediateSteps: Record<string, Decimal> = {};
  const breakdown: BreakdownLineItem[] = [];

  let custoBase = Decimal.ZERO;
  let impostoVenda = Decimal.ZERO;
  const comissaoMarketplaceRs = preco.mul(taxaMktRatio);
  let receitaLiquida = Decimal.ZERO;
  let margemRs = Decimal.ZERO;

  if (input.customFormula) {
    const compiled = compileValidatedFormula(
      input.customFormula,
      extractCustomParamUnits(profile)
    );
    const baseEnv = buildCustomFormulaBaseEnv(
      profile,
      custo,
      ipiRatio,
      preco,
      taxaMktRatio,
      taxaFixaRs,
      freteVendedorRs,
      retornoRs
    );
    const out = evaluateCompiledFormula(compiled, baseEnv);

    out.stepValues.forEach((val, key) => {
      intermediateSteps[key] = val;
    });
    custoBase = out.custoBase;
    impostoVenda = out.impostoVenda;
    receitaLiquida = out.receitaLiquida;
    margemRs = out.margemRs;

    breakdown.push(makeBrlLine("preco", "Preço de venda", "price", preco, preco));
    for (const step of input.customFormula.steps) {
      const stepKey = step.id.trim().toLowerCase();
      const val = out.stepValues.get(stepKey) ?? Decimal.ZERO;
      if (step.unit === "BRL") {
        breakdown.push(
          makeBrlLine(stepKey, step.label, step.category ?? "margin", val, preco)
        );
      } else {
        breakdown.push({
          key: stepKey,
          label: step.label,
          category: step.category ?? "margin",
          unit: step.unit,
          amount: val.toPctPoints().toFixed(2),
          formatted: val.formatRatioAsPct(2),
          shareOfPricePct: null,
        });
      }
    }
  } else if (profile.family === "ttd_478") {
    const p = profile.parameters;
    const icmsEntRatio = Decimal.from(p.icmsEntrada);
    const pisEntRatio = Decimal.from(p.pisCofinsEntrada);
    const icmsVenRatio = Decimal.from(p.icmsVenda);
    const pisVenRatio = Decimal.from(p.pisCofinsVenda);
    const credPresRatio = Decimal.from(p.creditoPresumidoIcms ?? "0");
    const difalRatio = Decimal.from(p.difalMedia);

    // Compra (Entrada) — Família TTD 478
    const precoComIpi = custo.mul(Decimal.ONE.add(ipiRatio));
    const icmsEntradaRs = custo.mul(icmsEntRatio);
    const pisEntradaRs = custo.sub(icmsEntradaRs).mul(pisEntRatio);
    const custoComCredito = precoComIpi.sub(icmsEntradaRs).sub(pisEntradaRs);

    // Venda — Família TTD 478 (preserva regra Seção 8.1: icms_entrada_rs soma em imposto_venda)
    const icmsVendaRs = preco.mul(icmsVenRatio);
    const pisVendaRs = preco.sub(icmsVendaRs).mul(pisVenRatio);
    const icmsEfetivoRs = icmsVendaRs.mul(Decimal.ONE.sub(credPresRatio));
    const difalRs = preco.mul(difalRatio);
    impostoVenda = pisVendaRs.add(icmsEfetivoRs).add(difalRs).add(icmsEntradaRs);

    receitaLiquida = preco
      .sub(impostoVenda)
      .sub(comissaoMarketplaceRs)
      .sub(taxaFixaRs)
      .sub(freteVendedorRs)
      .add(retornoRs);

    custoBase = custoComCredito;
    margemRs = receitaLiquida.sub(custoComCredito);

    intermediateSteps.preco_com_ipi = precoComIpi;
    intermediateSteps.icms_entrada_rs = icmsEntradaRs;
    intermediateSteps.pis_entrada_rs = pisEntradaRs;
    intermediateSteps.custo_com_credito = custoComCredito;
    intermediateSteps.icms_venda_rs = icmsVendaRs;
    intermediateSteps.pis_venda_rs = pisVendaRs;
    intermediateSteps.icms_efetivo_rs = icmsEfetivoRs;
    intermediateSteps.difal_rs = difalRs;
    intermediateSteps.imposto_venda = impostoVenda;
    intermediateSteps.comissao_marketplace_rs = comissaoMarketplaceRs;
    intermediateSteps.receita_liquida = receitaLiquida;
    intermediateSteps.margem_rs = margemRs;

    breakdown.push(
      makeBrlLine("preco", "Preço de venda", "price", preco, preco),
      makeBrlLine("custo_compra", "Custo de compra (antes dos créditos)", "cost", custo, preco, input.skuCost.costOrigin),
      makeBrlLine("preco_com_ipi", "Custo com IPI de entrada", "cost", precoComIpi, preco, input.skuCost.ipiOrigin),
      makeBrlLine("icms_entrada_rs", "(-) Crédito ICMS de entrada", "tax_credit", icmsEntradaRs, preco),
      makeBrlLine("pis_entrada_rs", "(-) Crédito PIS/COFINS de entrada", "tax_credit", pisEntradaRs, preco),
      makeBrlLine("custo_com_credito", "(=) Custo efetivo com crédito", "cost", custoComCredito, preco),
      makeBrlLine("pis_venda_rs", "(-) PIS/COFINS sobre venda", "tax_sale", pisVendaRs, preco),
      makeBrlLine("icms_efetivo_rs", "(-) ICMS efetivo (após crédito presumido)", "tax_sale", icmsEfetivoRs, preco),
      makeBrlLine("difal_rs", "(-) Difal média estimada", "tax_sale", difalRs, preco),
      makeBrlLine("icms_entrada_estorno_ttd", "(-) Ajuste ICMS entrada (regra TTD 478)", "tax_sale", icmsEntradaRs, preco),
      makeBrlLine("imposto_venda", "(=) Total de impostos da venda", "tax_sale", impostoVenda, preco),
      makeBrlLine("comissao_marketplace_rs", "(-) Comissão do marketplace", "marketplace_fee", comissaoMarketplaceRs, preco, input.marketplace.commissionOrigin),
      makeBrlLine("taxa_fixa_rs", "(-) Taxa fixa por item", "marketplace_fee", taxaFixaRs, preco, input.marketplace.fixedFeeOrigin),
      makeBrlLine("frete_vendedor", "(-) Frete pago pelo vendedor", "shipping", freteVendedorRs, preco, input.marketplace.shippingOrigin),
      makeBrlLine("retorno_marketplace_rs", "(+) Retorno / subsídio marketplace", "rebate", retornoRs, preco, input.marketplace.rebateOrigin),
      makeBrlLine("receita_liquida", "(=) Receita líquida", "net_revenue", receitaLiquida, preco),
      makeBrlLine("margem_rs", "(=) Margem de contribuição (R$)", "margin", margemRs, preco)
    );
  } else {
    // Família CS (`cs_fabricado_sem_ppb`, `cs_importado`, `painel_solar_importado`)
    const p = profile.parameters;
    const icmsRatio = Decimal.from(p.icmsVenda);
    const pisRatio = Decimal.from(p.pisCofinsVenda);
    const difalRatio = Decimal.from(p.difalMedia);
    const credPresPp = Decimal.from(p.creditoPresumidoIcms ?? "0");

    // Seção 8.2: `venda_sem_ipi = preco * (1 - ipi_saida%)`
    const vendaSemIpi = preco.mul(Decimal.ONE.sub(ipiRatio));
    const icmsRs = vendaSemIpi.mul(icmsRatio);
    const pisRs = vendaSemIpi.sub(icmsRs).mul(pisRatio);
    const difalRs = vendaSemIpi.mul(difalRatio);

    if (p.creditoPresumidoTipo === "pontos_percentuais_sobre_venda_sem_ipi") {
      // CS importado / Painel Solar Importado
      const credPresRs = vendaSemIpi.mul(credPresPp);
      const icmsLiquidoRs = icmsRs.sub(credPresRs);
      impostoVenda = pisRs.add(icmsLiquidoRs);
      intermediateSteps.credito_presumido_rs = credPresRs;
      intermediateSteps.icms_liquido_rs = icmsLiquidoRs;
    } else {
      // CS Fabricado Sem PPB
      impostoVenda = icmsRs.add(pisRs).add(difalRs);
    }

    // Taxa do marketplace incide sobre o preço cheio (`preco`), impostos sobre `venda_sem_ipi`
    receitaLiquida = vendaSemIpi
      .sub(impostoVenda)
      .sub(comissaoMarketplaceRs)
      .sub(taxaFixaRs)
      .sub(freteVendedorRs)
      .add(retornoRs);

    custoBase = custo;
    margemRs = receitaLiquida.sub(custo);

    intermediateSteps.venda_sem_ipi = vendaSemIpi;
    intermediateSteps.icms_rs = icmsRs;
    intermediateSteps.pis_rs = pisRs;
    intermediateSteps.difal_rs = difalRs;
    intermediateSteps.imposto_venda = impostoVenda;
    intermediateSteps.comissao_marketplace_rs = comissaoMarketplaceRs;
    intermediateSteps.receita_liquida = receitaLiquida;
    intermediateSteps.margem_rs = margemRs;

    const ipiSaidaDeduzidoRs = preco.sub(vendaSemIpi);
    breakdown.push(
      makeBrlLine("preco", "Preço de venda (com IPI)", "price", preco, preco),
      makeBrlLine("ipi_saida_rs", "(-) IPI de saída", "tax_sale", ipiSaidaDeduzidoRs, preco, input.skuCost.ipiOrigin),
      makeBrlLine("venda_sem_ipi", "(=) Venda sem IPI", "price", vendaSemIpi, preco),
      makeBrlLine("icms_rs", "(-) ICMS sobre venda sem IPI", "tax_sale", icmsRs, preco),
      makeBrlLine("pis_rs", "(-) PIS/COFINS sobre venda sem IPI", "tax_sale", pisRs, preco)
    );
    if (p.creditoPresumidoTipo === "pontos_percentuais_sobre_venda_sem_ipi") {
      breakdown.push(
        makeBrlLine(
          "credito_presumido_rs",
          "(+) Crédito presumido ICMS (p.p. sobre venda s/ IPI)",
          "tax_credit",
          intermediateSteps.credito_presumido_rs,
          preco
        )
      );
    } else {
      breakdown.push(
        makeBrlLine("difal_rs", "(-) Difal média sobre venda sem IPI", "tax_sale", difalRs, preco)
      );
    }
    breakdown.push(
      makeBrlLine("imposto_venda", "(=) Total de impostos da venda", "tax_sale", impostoVenda, preco),
      makeBrlLine("comissao_marketplace_rs", "(-) Comissão do marketplace (sobre preço cheio)", "marketplace_fee", comissaoMarketplaceRs, preco, input.marketplace.commissionOrigin),
      makeBrlLine("taxa_fixa_rs", "(-) Taxa fixa por item", "marketplace_fee", taxaFixaRs, preco, input.marketplace.fixedFeeOrigin),
      makeBrlLine("frete_vendedor", "(-) Frete pago pelo vendedor", "shipping", freteVendedorRs, preco, input.marketplace.shippingOrigin),
      makeBrlLine("retorno_marketplace_rs", "(+) Retorno / subsídio marketplace", "rebate", retornoRs, preco, input.marketplace.rebateOrigin),
      makeBrlLine("receita_liquida", "(=) Receita líquida", "net_revenue", receitaLiquida, preco),
      makeBrlLine(
        "custo_produto",
        profile.costType === "com_credito" ? "(-) Custo com crédito" : "(-) Custo líquido",
        "cost",
        custo,
        preco,
        input.skuCost.costOrigin
      ),
      makeBrlLine("margem_rs", "(=) Margem de contribuição (R$)", "margin", margemRs, preco)
    );
  }

  // Validação obrigatória Seção 4: Receita líquida <= 0 => alerta de prejuízo, SEM percentual!
  const isLoss = receitaLiquida.lte(Decimal.ZERO) || preco.lte(Decimal.ZERO);
  let marginPctOnNetRevenue: string | null = null;
  let marginPctOnNetRevenueFormatted: string | null = null;
  let marginPctOnPrice: string | null = null;
  let marginPctOnPriceFormatted: string | null = null;
  let lossAlertMessage: string | null = null;

  if (isLoss) {
    lossAlertMessage =
      "Prejuízo operacional: a receita líquida após impostos, comissão e frete é zero ou negativa. Percentual de margem suprimido para evitar distorção.";
    warnings.push({
      code: "LOSS_NET_REVENUE_NON_POSITIVE",
      severity: "critical",
      message: lossAlertMessage,
    });
  } else {
    const ratioOnNetRev = margemRs.div(receitaLiquida);
    const ratioOnPrice = margemRs.div(preco);
    marginPctOnNetRevenue = ratioOnNetRev.toPctPoints().toFixed(2);
    marginPctOnNetRevenueFormatted = ratioOnNetRev.formatRatioAsPct(2);
    marginPctOnPrice = ratioOnPrice.toPctPoints().toFixed(2);
    marginPctOnPriceFormatted = ratioOnPrice.formatRatioAsPct(2);

    if (margemRs.lt(Decimal.ZERO)) {
      warnings.push({
        code: "NEGATIVE_MARGIN",
        severity: "warning",
        message: `Margem negativa (${margemRs.formatBRL()}): a receita líquida não cobre o custo do produto.`,
      });
    }
  }

  return {
    status: "ok",
    family: input.customFormula ? "custom" : profile.family,
    profileId: profile.id,
    profileVersion: profile.versionNumber,
    formulaVersionId: input.customFormula?.id ?? profile.formulaVersionId ?? null,
    priceRs: preco.toFixed(2),
    priceFormatted: preco.formatBRL(2),
    baseCostRs: custoBase.toFixed(2),
    salesTaxesRs: impostoVenda.toFixed(2),
    marketplaceCommissionRs: comissaoMarketplaceRs.toFixed(2),
    fixedFeeRs: taxaFixaRs.toFixed(2),
    sellerShippingRs: freteVendedorRs.toFixed(2),
    marketplaceRebateRs: retornoRs.toFixed(2),
    netRevenueRs: receitaLiquida.toFixed(2),
    netRevenueFormatted: receitaLiquida.formatBRL(2),
    marginRs: margemRs.toFixed(2),
    marginRsFormatted: margemRs.formatBRL(2),
    marginPctOnNetRevenue,
    marginPctOnNetRevenueFormatted,
    marginPctOnPrice,
    marginPctOnPriceFormatted,
    isLoss,
    lossAlertMessage,
    intermediateSteps,
    breakdown,
    warnings,
    inputSnapshot: buildInputSnapshot(preco, input.skuCost, input.marketplace),
  };
}

function solveAnalyticalReverseSingleBand(params: {
  profile: PricingProfileDefinition;
  customFormula?: PricingFormulaDefinition | null;
  targetMarginRatio: Decimal;
  custo: Decimal;
  ipiRatio: Decimal;
  marketplace: MarketplaceFeeInputs;
}):
  | {
      ok: true;
      price: Decimal;
      method: "analytical" | "numerical_secant_bisection";
      warnings: CalculationWarning[];
    }
  | {
      ok: false;
      reasonCode: "TARGET_MARGIN_GTE_100" | "NON_POSITIVE_DENOMINATOR" | "SOLVER_NO_FEASIBLE_PRICE";
      message: string;
      warnings: CalculationWarning[];
    } {
  const { profile, customFormula, targetMarginRatio, custo, ipiRatio, marketplace } = params;

  if (targetMarginRatio.gte(Decimal.ONE)) {
    return {
      ok: false,
      reasonCode: "TARGET_MARGIN_GTE_100",
      message:
        "Margem desejada igual ou superior a 100% da receita líquida é impossível: a receita líquida precisaria ser infinita.",
      warnings: [],
    };
  }

  const taxaMktRatio = Decimal.fromPctPoints(marketplace.commissionPctPoints);
  const taxaFixaRs = Decimal.from(marketplace.fixedFeeRs ?? "0");
  const freteRs = Decimal.from(marketplace.sellerShippingRs ?? "0");
  const retornoRs = Decimal.from(marketplace.marketplaceRebateRs ?? "0");

  if (customFormula) {
    const compiled = compileValidatedFormula(
      customFormula,
      extractCustomParamUnits(profile)
    );
    const baseEnv = buildCustomFormulaBaseEnv(
      profile,
      custo,
      ipiRatio,
      Decimal.ONE,
      taxaMktRatio,
      taxaFixaRs,
      freteRs,
      retornoRs
    );
    baseEnv.delete("preco");
    const solved = solveCustomFormulaReversePrice(compiled, baseEnv, targetMarginRatio);
    if (!solved.feasible) {
      return {
        ok: false,
        reasonCode: solved.reasonCode,
        message: solved.message,
        warnings: solved.warnings,
      };
    }
    return {
      ok: true,
      price: solved.price,
      method: solved.method,
      warnings: solved.warnings,
    };
  }

  const oneMinusMargin = Decimal.ONE.sub(targetMarginRatio);
  if (oneMinusMargin.lte(Decimal.ZERO)) {
    return {
      ok: false,
      reasonCode: "TARGET_MARGIN_GTE_100",
      message: "Margem desejada inválida (>= 100%).",
      warnings: [],
    };
  }

  const p = profile.parameters;

  if (profile.family === "ttd_478") {
    const icmsEntRatio = Decimal.from(p.icmsEntrada);
    const pisEntRatio = Decimal.from(p.pisCofinsEntrada);
    const icmsVenRatio = Decimal.from(p.icmsVenda);
    const pisVenRatio = Decimal.from(p.pisCofinsVenda);
    const credPresRatio = Decimal.from(p.creditoPresumidoIcms ?? "0");
    const difalRatio = Decimal.from(p.difalMedia);

    const icmsEntradaRs = custo.mul(icmsEntRatio);
    const pisEntradaRs = custo.sub(icmsEntradaRs).mul(pisEntRatio);
    const custoComCredito = custo
      .mul(Decimal.ONE.add(ipiRatio))
      .sub(icmsEntradaRs)
      .sub(pisEntradaRs);

    const receitaNecessaria = custoComCredito.div(oneMinusMargin);

    // k = (1 - icms_venda%) * pis_cofins% + icms_venda% * (1 - credito_presumido%) + difal_media%
    const k = Decimal.ONE.sub(icmsVenRatio)
      .mul(pisVenRatio)
      .add(icmsVenRatio.mul(Decimal.ONE.sub(credPresRatio)))
      .add(difalRatio);

    const denominator = Decimal.ONE.sub(k).sub(taxaMktRatio);
    if (denominator.lte(Decimal.ZERO)) {
      return {
        ok: false,
        reasonCode: "NON_POSITIVE_DENOMINATOR",
        message: `Margem impossível neste perfil/taxa: a soma dos impostos incidentes sobre o preço (${k.formatRatioAsPct()}) com a comissão do marketplace (${taxaMktRatio.formatRatioAsPct()}) consome 100% ou mais do preço de venda.`,
        warnings: [],
      };
    }

    const numerator = receitaNecessaria
      .add(icmsEntradaRs)
      .add(taxaFixaRs)
      .add(freteRs)
      .sub(retornoRs);

    if (numerator.lte(Decimal.ZERO)) {
      return {
        ok: true,
        price: Decimal.from("0.01"),
        method: "analytical",
        warnings: [],
      };
    }

    return {
      ok: true,
      price: numerator.div(denominator),
      method: "analytical",
      warnings: [],
    };
  }

  // Família CS
  const icmsRatio = Decimal.from(p.icmsVenda);
  const pisRatio = Decimal.from(p.pisCofinsVenda);
  const difalRatio = Decimal.from(p.difalMedia);
  const credPresPp = Decimal.from(p.creditoPresumidoIcms ?? "0");

  const receitaNecessaria = custo.div(oneMinusMargin);

  const k =
    p.creditoPresumidoTipo === "pontos_percentuais_sobre_venda_sem_ipi"
      ? Decimal.ONE.sub(icmsRatio).mul(pisRatio).add(icmsRatio.sub(credPresPp))
      : icmsRatio.add(Decimal.ONE.sub(icmsRatio).mul(pisRatio)).add(difalRatio);

  // denominador = (1 - ipi_saida%) * (1 - k) - taxa_marketplace%
  const denominator = Decimal.ONE.sub(ipiRatio)
    .mul(Decimal.ONE.sub(k))
    .sub(taxaMktRatio);

  if (denominator.lte(Decimal.ZERO)) {
    return {
      ok: false,
      reasonCode: "NON_POSITIVE_DENOMINATOR",
      message: `Margem impossível neste perfil/taxa: os tributos (IPI de saída + impostos sobre venda) somados à comissão do marketplace (${taxaMktRatio.formatRatioAsPct()}) consomem 100% ou mais do preço.`,
      warnings: [],
    };
  }

  const numerator = receitaNecessaria.add(taxaFixaRs).add(freteRs).sub(retornoRs);
  if (numerator.lte(Decimal.ZERO)) {
    return {
      ok: true,
      price: Decimal.from("0.01"),
      method: "analytical",
      warnings: [],
    };
  }

  return {
    ok: true,
    price: numerator.div(denominator),
    method: "analytical",
    warnings: [],
  };
}

function findMatchingTier(
  ruleSet: MarketplaceFeeRuleSet,
  price: Decimal,
  listingType?: "classic" | "premium" | "any",
  weightGrams?: number | null
): MarketplaceFeeTier | null {
  for (const tier of ruleSet.tiers) {
    if (
      tier.listingType &&
      tier.listingType !== "any" &&
      listingType &&
      listingType !== "any" &&
      tier.listingType !== listingType
    ) {
      continue;
    }
    if (
      tier.maxWeightGrams !== null &&
      tier.maxWeightGrams !== undefined &&
      weightGrams !== null &&
      weightGrams !== undefined &&
      weightGrams > tier.maxWeightGrams
    ) {
      continue;
    }

    const minP = Decimal.from(tier.minPrice);
    const maxP = tier.maxPrice !== null ? Decimal.from(tier.maxPrice) : null;
    if (price.gte(minP) && (maxP === null || price.lt(maxP))) {
      return tier;
    }
  }
  return null;
}

function applyTierToMarketplaceInputs(
  base: MarketplaceFeeInputs,
  tier: MarketplaceFeeTier,
  ruleSetOrigin: MarketplaceFeeRuleSet["origin"]
): MarketplaceFeeInputs {
  const updated: MarketplaceFeeInputs = {
    ...base,
    fixedFeeRs: tier.fixedFeeRs,
    fixedFeeOrigin: ruleSetOrigin,
  };

  if (tier.commissionPctPoints !== null && tier.commissionPctPoints !== undefined) {
    updated.commissionPctPoints = tier.commissionPctPoints;
    updated.commissionOrigin = ruleSetOrigin;
  }

  if (tier.sellerShippingRs !== null && tier.sellerShippingRs !== undefined) {
    // Se frete grátis for obrigatório na faixa (ex.: ML >= R$ 79) ou se o anúncio já oferecia frete grátis
    if (tier.freeShippingMandatory || base.freeShipping || Decimal.from(tier.sellerShippingRs).gt(Decimal.ZERO)) {
      updated.sellerShippingRs = tier.freeShippingMandatory || base.freeShipping
        ? tier.sellerShippingRs
        : "0.00";
      updated.shippingOrigin = ruleSetOrigin;
    }
  }

  return updated;
}

/**
 * Sentido 2 (`Margem Desejada → Preço`):
 * - Valida margem desejada < 100% e denominador > 0
 * - Se `feeRuleSet` for fornecido, verifica se o preço calculado muda a faixa de taxa fixa/frete
 *   e recalcula iterativamente até estabilizar (tratando também oscilação na fronteira de faixa,
 *   ex.: degrau de R$ 79,00 do ML)
 * - Aplica arredondamento psicológico opcional (ex.: `,90`) e recalcula a margem real final.
 */
export function calculateMarginToPrice(
  input: ReverseCalculationInput
): ReverseCalculationResult {
  const pending = checkPendingInputs(input.profile, input.skuCost);
  if (pending) {
    return pending;
  }

  const profile = input.profile!;
  const custo = Decimal.from(input.skuCost.costRs!);
  const ipiRatio = Decimal.fromPctPoints(input.skuCost.ipiPctPoints!);
  const targetMarginPct = Decimal.from(input.targetMarginPctPoints);
  const targetMarginRatio = Decimal.fromPctPoints(targetMarginPct);

  let activeMarketplace: MarketplaceFeeInputs = { ...input.marketplace };
  const initialTier =
    input.feeRuleSet && input.currentListingPriceRs !== null && input.currentListingPriceRs !== undefined
      ? findMatchingTier(
          input.feeRuleSet,
          Decimal.from(input.currentListingPriceRs),
          activeMarketplace.listingType,
          activeMarketplace.weightGrams
        )
      : input.feeRuleSet
      ? findMatchingTier(
          input.feeRuleSet,
          Decimal.from("100.00"),
          activeMarketplace.listingType,
          activeMarketplace.weightGrams
        )
      : null;

  if (
    input.feeRuleSet &&
    initialTier &&
    input.currentListingPriceRs !== null &&
    input.currentListingPriceRs !== undefined
  ) {
    // Mantém os valores iniciais do snapshot do anúncio na 1ª tentativa; só troca se mudar de faixa!
  }

  const initialFixedStr = Decimal.from(activeMarketplace.fixedFeeRs ?? "0").toFixed(2);
  const initialShipStr = Decimal.from(activeMarketplace.sellerShippingRs ?? "0").toFixed(2);
  const initialCommStr = Decimal.from(activeMarketplace.commissionPctPoints).toFixed(2);

  let currentBandId: string | null = initialTier?.id ?? null;
  const visitedBandIds = new Set<string>(currentBandId ? [currentBandId] : []);

  let exactPrice = Decimal.ZERO;
  let solverMethod: "analytical" | "numerical_secant_bisection" = "analytical";
  const warnings: CalculationWarning[] = [];
  let iterationsUsed = 1;
  let oscillationResolved = false;
  let finalTier: MarketplaceFeeTier | null = initialTier;

  for (let iter = 1; iter <= MAX_BAND_ITERATIONS; iter++) {
    iterationsUsed = iter;
    const solved = solveAnalyticalReverseSingleBand({
      profile,
      customFormula: input.customFormula,
      targetMarginRatio,
      custo,
      ipiRatio,
      marketplace: activeMarketplace,
    });

    if (!solved.ok) {
      return {
        status: "impossible",
        reasonCode: solved.reasonCode,
        message: solved.message,
        warnings: [...warnings, ...solved.warnings],
      };
    }

    exactPrice = solved.price;
    solverMethod = solved.method;
    for (const w of solved.warnings) {
      if (!warnings.some((ew) => ew.code === w.code)) warnings.push(w);
    }

    if (!input.feeRuleSet) {
      break;
    }

    const landedTier = findMatchingTier(
      input.feeRuleSet,
      exactPrice,
      activeMarketplace.listingType,
      activeMarketplace.weightGrams
    );

    if (!landedTier || landedTier.id === currentBandId) {
      finalTier = landedTier ?? finalTier;
      break;
    }

    // Detecta ciclo/oscilação entre faixas vizinhas (ex.: < 79 pede R$ 81, e >= 79 sem taxa fixa pede R$ 75)
    if (visitedBandIds.has(landedTier.id)) {
      oscillationResolved = true;
      const candidates: Array<{
        price: Decimal;
        tier: MarketplaceFeeTier;
        mkt: MarketplaceFeeInputs;
      }> = [];

      for (const tier of input.feeRuleSet.tiers) {
        const tierMkt = applyTierToMarketplaceInputs(
          input.marketplace,
          tier,
          input.feeRuleSet.origin
        );
        const tierSolve = solveAnalyticalReverseSingleBand({
          profile,
          customFormula: input.customFormula,
          targetMarginRatio,
          custo,
          ipiRatio,
          marketplace: tierMkt,
        });

        const minTierPrice = Decimal.from(tier.minPrice);
        const maxTierPrice = tier.maxPrice !== null ? Decimal.from(tier.maxPrice) : null;

        // Testa tanto o preço exato da faixa quanto o piso `minPrice` da faixa
        const testPrices = tierSolve.ok
          ? [tierSolve.price, minTierPrice]
          : [minTierPrice];

        for (const candP of testPrices) {
          const inBounds =
            candP.gte(minTierPrice) && (maxTierPrice === null || candP.lt(maxTierPrice));
          if (!inBounds) continue;

          const fwd = calculatePriceToMargin({
            profile,
            customFormula: input.customFormula,
            priceRs: candP,
            skuCost: input.skuCost,
            marketplace: tierMkt,
          });
          if (
            fwd.status === "ok" &&
            !fwd.isLoss &&
            fwd.marginPctOnNetRevenue !== null &&
            Decimal.from(fwd.marginPctOnNetRevenue).gte(targetMarginPct.sub("0.01"))
          ) {
            candidates.push({ price: candP, tier, mkt: tierMkt });
          }
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => a.price.cmp(b.price));
        exactPrice = candidates[0].price;
        finalTier = candidates[0].tier;
        activeMarketplace = candidates[0].mkt;
      }
      break;
    }

    visitedBandIds.add(landedTier.id);
    currentBandId = landedTier.id;
    finalTier = landedTier;
    activeMarketplace = applyTierToMarketplaceInputs(
      input.marketplace,
      landedTier,
      input.feeRuleSet.origin
    );
  }

  let bandChange: BandChangeNotice | null = null;
  const newFixedStr = Decimal.from(activeMarketplace.fixedFeeRs ?? "0").toFixed(2);
  const newShipStr = Decimal.from(activeMarketplace.sellerShippingRs ?? "0").toFixed(2);
  const newCommStr = Decimal.from(activeMarketplace.commissionPctPoints).toFixed(2);

  const feeValuesChanged =
    newFixedStr !== initialFixedStr ||
    newShipStr !== initialShipStr ||
    newCommStr !== initialCommStr;

  if (input.feeRuleSet && finalTier && (finalTier.id !== initialTier?.id || feeValuesChanged)) {
    const msg = oscillationResolved
      ? `O preço calculado cruzou a fronteira de faixa para "${finalTier.label}" e estabilizou no piso da faixa (${exactPrice.formatBRL()}) para preservar a margem desejada.`
      : `O preço sugerido mudou a faixa do marketplace para "${finalTier.label}" (taxa fixa ${Decimal.from(
          initialFixedStr
        ).formatBRL()} → ${Decimal.from(newFixedStr).formatBRL()}; frete vendedor ${Decimal.from(
          initialShipStr
        ).formatBRL()} → ${Decimal.from(newShipStr).formatBRL()}). Recalculado automaticamente até estabilizar.`;

    bandChange = {
      previousBandId: initialTier?.id ?? null,
      previousBandLabel: initialTier?.label ?? null,
      newBandId: finalTier.id,
      newBandLabel: finalTier.label,
      previousFixedFeeRs: initialFixedStr,
      newFixedFeeRs: newFixedStr,
      previousShippingRs: initialShipStr,
      newShippingRs: newShipStr,
      previousCommissionPctPoints: initialCommStr,
      newCommissionPctPoints: newCommStr,
      iterationsUsed,
      oscillationResolvedAtBoundary: oscillationResolved,
      message: msg,
    };

    warnings.push({
      code: oscillationResolved
        ? "BAND_OSCILLATION_RESOLVED_AT_FLOOR"
        : "FEE_OR_SHIPPING_BAND_CHANGED",
      severity: "warning",
      message: msg,
    });
  }

  const exactForwardRes = calculatePriceToMargin({
    profile,
    customFormula: input.customFormula,
    priceRs: exactPrice,
    skuCost: input.skuCost,
    marketplace: activeMarketplace,
    staleThresholdHours: input.staleThresholdHours,
    nowIso: input.nowIso,
  });

  if (exactForwardRes.status !== "ok") {
    return exactForwardRes;
  }

  const roundingStrategy = input.psychologicalRounding ?? "none";
  const suggestedPrice = applyPsychologicalPriceRounding(exactPrice, roundingStrategy);

  // Verifica se o próprio arredondamento psicológico cruzou uma fronteira de faixa (ex.: R$ 78,95 -> R$ 79,90)
  let roundedMarketplace = activeMarketplace;
  if (input.feeRuleSet) {
    const roundedTier = findMatchingTier(
      input.feeRuleSet,
      suggestedPrice,
      activeMarketplace.listingType,
      activeMarketplace.weightGrams
    );
    if (roundedTier && roundedTier.id !== finalTier?.id) {
      roundedMarketplace = applyTierToMarketplaceInputs(
        input.marketplace,
        roundedTier,
        input.feeRuleSet.origin
      );
      warnings.push({
        code: "FEE_OR_SHIPPING_BAND_CHANGED",
        severity: "warning",
        message: `O arredondamento psicológico para ${suggestedPrice.formatBRL()} alterou a faixa do marketplace para "${roundedTier.label}". A margem real foi recalculada na nova faixa.`,
      });
    }
  }

  const realMarginAtSuggestedRes = calculatePriceToMargin({
    profile,
    customFormula: input.customFormula,
    priceRs: suggestedPrice,
    skuCost: input.skuCost,
    marketplace: roundedMarketplace,
    staleThresholdHours: input.staleThresholdHours,
    nowIso: input.nowIso,
  });

  if (realMarginAtSuggestedRes.status !== "ok") {
    return realMarginAtSuggestedRes;
  }

  return {
    status: "ok",
    exactPriceRs: exactPrice.toFixed(2),
    exactPriceFormatted: exactPrice.formatBRL(2),
    exactForward: exactForwardRes,
    roundingStrategy,
    suggestedPriceRs: suggestedPrice.toFixed(2),
    suggestedPriceFormatted: suggestedPrice.formatBRL(2),
    realMarginAtSuggestedPrice: realMarginAtSuggestedRes,
    bandChange,
    solverMethod,
    warnings: [...warnings, ...realMarginAtSuggestedRes.warnings],
  };
}

/**
 * Cria um snapshot completo e imutável de uma simulação (perfil + versão da fórmula + origens/datas),
 * garantindo que futuras edições de perfis/fórmulas jamais alterem simulações antigas.
 */
export function createImmutableSimulationSnapshot(params: {
  canonicalListingKey: string;
  profile: PricingProfileDefinition;
  customFormula?: PricingFormulaDefinition | null;
  mode: "price_to_margin" | "margin_to_price";
  inputs: SavedSimulationSnapshot["inputs"];
  forwardResult: ForwardCalculatedResult;
  savedAt?: string;
}): SavedSimulationSnapshot {
  const clonedProfile = JSON.parse(JSON.stringify(params.profile)) as PricingProfileDefinition;
  const clonedFormula = params.customFormula
    ? (JSON.parse(JSON.stringify(params.customFormula)) as PricingFormulaDefinition)
    : null;
  const rawResult = JSON.parse(
    JSON.stringify(params.forwardResult)
  ) as Omit<ForwardCalculatedResult, "intermediateSteps"> & {
    intermediateSteps: Record<string, string>;
  };
  const restoredSteps: Record<string, Decimal> = {};
  for (const [k, v] of Object.entries(rawResult.intermediateSteps ?? {})) {
    restoredSteps[k] = Decimal.from(v);
  }
  const clonedResult: ForwardCalculatedResult = {
    ...rawResult,
    intermediateSteps: restoredSteps,
  };

  return {
    canonicalListingKey: params.canonicalListingKey,
    profileId: clonedProfile.id,
    profileVersion: clonedProfile.versionNumber,
    profileSnapshot: clonedProfile,
    formulaSnapshot: clonedFormula,
    mode: params.mode,
    inputs: JSON.parse(JSON.stringify(params.inputs)),
    sourcedSnapshot: JSON.parse(JSON.stringify(params.forwardResult.inputSnapshot)),
    forwardResult: clonedResult,
    savedAt: params.savedAt ?? new Date().toISOString(),
  };
}

/**
 * Reproduz a leitura/reavaliação de uma simulação histórica usando EXCLUSIVAMENTE
 * as versões de perfil e fórmula congeladas no snapshot salvo.
 */
export function replaySavedSimulationSnapshot(
  snapshot: SavedSimulationSnapshot
): ForwardCalculatedResult {
  const replayed = calculatePriceToMargin({
    profile: snapshot.profileSnapshot,
    customFormula: snapshot.formulaSnapshot,
    priceRs: snapshot.forwardResult.priceRs,
    skuCost: snapshot.inputs.skuCost,
    marketplace: snapshot.inputs.marketplace,
  });

  if (replayed.status !== "ok") {
    return snapshot.forwardResult;
  }
  return replayed;
}
