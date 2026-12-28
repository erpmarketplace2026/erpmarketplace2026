import { Decimal, type DecimalInput } from "./decimal";
import type {
  CalculationWarning,
  IpiInputType,
  PendingReasonCode,
  SkuCostInputs,
  ValueOrigin,
} from "./types";

export interface PricingProductCostRecordInput {
  costAmount?: DecimalInput | null;
  costSource: "manual" | "protheus";
  costUpdatedAt?: string | null;

  ipiPctPoints?: DecimalInput | null;
  ipiSource: "manual" | "protheus";
  ipiUpdatedAt?: string | null;

  pendingProtheusCost?: DecimalInput | null;
  pendingProtheusIpiPctPoints?: DecimalInput | null;
  pendingProtheusSyncedAt?: string | null;
}

export interface ErpKitComponentCostInput {
  componentProductId: string;
  componentSku: string;
  quantity: DecimalInput;
  unitCostRs: DecimalInput | null | undefined;
  ipiPctPoints: DecimalInput | null | undefined;
}

export interface ErpProductCostSnapshotInput {
  productId: string;
  sku: string;
  productType: "simple" | "ppf_piece" | "kit";
  usesPpfRoll: boolean;
  manualCost?: DecimalInput | null;
  extraCost?: DecimalInput | null;
  ppfCalculatedCost?: DecimalInput | null;
  computedTotalCost?: DecimalInput | null;
  updatedAt?: string | null;
  kitComponents?: ErpKitComponentCostInput[];
}

export interface ResolveSkuCostAndIpiParams {
  ipiType: IpiInputType;
  quantityPerSale?: DecimalInput;
  simulationOverride?: {
    costRs?: DecimalInput | null;
    ipiPctPoints?: DecimalInput | null;
  } | null;
  pricingProductCost?: PricingProductCostRecordInput | null;
  erpProduct?: ErpProductCostSnapshotInput | null;
  listingLevelManual?: {
    costRs?: DecimalInput | null;
    ipiPctPoints?: DecimalInput | null;
    updatedAt?: string | null;
  } | null;
}

/**
 * Resolve de forma pura e determinística a precedência de Custo e IPI para:
 * - Produto Simples (`simple`: `computed_total_cost` ou `manual_cost + extra_cost`)
 * - Peça PPF (`ppf_piece` / `usesPpfRoll`: `computed_total_cost` da bobina PEPS + `extra_cost`)
 * - Kit / Composição BOM (`kit`: soma ponderada dos componentes + `kit.extra_cost`, com IPI
 *   ponderado pelo custo na entrada TTD ou alerta de revisão em IPI de saída misto na família CS)
 *
 * Ordem estrita de precedência:
 * 1. `simulationOverride` ("usar só nesta simulação")
 * 2. `pricingProductCost` salvo no produto interno (`manual` nunca é sobrescrito em silêncio por `protheus`;
 *    se `pendingProtheus*` divergir do valor manual, preserva o manual e sinaliza `PROTHEUS_DIVERGENCE_PENDING`)
 * 3. `erpProduct` (`erp_products` existente multiplicado por `quantityPerSale` do vínculo)
 * 4. `listingLevelManual` (custo/IPI manual no anúncio ainda sem vínculo com `erp_products`)
 * 5. Ausente => retorna `null` e registra `MISSING_COST` / `MISSING_IPI` (jamais custo zero silencioso!).
 */
export function resolveSkuCostAndIpi(params: ResolveSkuCostAndIpiParams): SkuCostInputs {
  const qtyPerSale = Decimal.from(params.quantityPerSale ?? "1");
  const safeQty = qtyPerSale.gt(Decimal.ZERO) ? qtyPerSale : Decimal.ONE;

  const warnings: CalculationWarning[] = [];
  const pendingReasons: PendingReasonCode[] = [];

  let resolvedUnitCost: Decimal | null = null;
  let costOrigin: ValueOrigin = "manual";
  let costUpdatedAt: string | null = null;

  let resolvedIpiPct: Decimal | null = null;
  let ipiOrigin: ValueOrigin = "manual";
  let ipiUpdatedAt: string | null = null;
  let hasProtheusDivergence = false;

  const rec = params.pricingProductCost;

  // Verifica divergência Protheus × Manual (nunca sobrescreve valor manual em silêncio)
  if (rec) {
    if (
      rec.costSource === "manual" &&
      rec.costAmount !== null &&
      rec.costAmount !== undefined &&
      rec.pendingProtheusCost !== null &&
      rec.pendingProtheusCost !== undefined
    ) {
      const manualDec = Decimal.from(rec.costAmount);
      const prothDec = Decimal.from(rec.pendingProtheusCost);
      if (!manualDec.eq(prothDec)) {
        hasProtheusDivergence = true;
        warnings.push({
          code: "PROTHEUS_DIVERGENCE_PENDING",
          severity: "warning",
          message: `Divergência de custo detectada: valor manual (${manualDec.formatBRL()}) mantido; Protheus informou ${prothDec.formatBRL()}. Confirme qual deseja usar.`,
        });
      }
    }

    if (
      rec.ipiSource === "manual" &&
      rec.ipiPctPoints !== null &&
      rec.ipiPctPoints !== undefined &&
      rec.pendingProtheusIpiPctPoints !== null &&
      rec.pendingProtheusIpiPctPoints !== undefined
    ) {
      const manualIpi = Decimal.from(rec.ipiPctPoints);
      const prothIpi = Decimal.from(rec.pendingProtheusIpiPctPoints);
      if (!manualIpi.eq(prothIpi)) {
        hasProtheusDivergence = true;
        warnings.push({
          code: "PROTHEUS_DIVERGENCE_PENDING",
          severity: "warning",
          message: `Divergência de IPI detectada: valor manual (${manualIpi.formatPctPoints()}) mantido; Protheus informou ${prothIpi.formatPctPoints()}.`,
        });
      }
    }
  }

  // =========================================================================
  // 1. RESOLUÇÃO DO CUSTO (R$)
  // =========================================================================
  if (
    params.simulationOverride?.costRs !== null &&
    params.simulationOverride?.costRs !== undefined
  ) {
    const simCost = Decimal.from(params.simulationOverride.costRs);
    if (simCost.gt(Decimal.ZERO)) {
      resolvedUnitCost = simCost;
      costOrigin = "simulation_override";
    }
  }

  if (!resolvedUnitCost && rec?.costAmount !== null && rec?.costAmount !== undefined) {
    const recCost = Decimal.from(rec.costAmount);
    if (recCost.gt(Decimal.ZERO)) {
      resolvedUnitCost = recCost.mul(safeQty);
      costOrigin = rec.costSource;
      costUpdatedAt = rec.costUpdatedAt ?? null;
    }
  }

  if (!resolvedUnitCost && params.erpProduct) {
    const erp = params.erpProduct;
    const manual = Decimal.from(erp.manualCost ?? "0");
    const extra = Decimal.from(erp.extraCost ?? "0");
    const ppfCalc = Decimal.from(erp.ppfCalculatedCost ?? "0");
    const computed =
      erp.computedTotalCost !== null && erp.computedTotalCost !== undefined
        ? Decimal.from(erp.computedTotalCost)
        : null;

    if (erp.productType === "kit") {
      const comps = erp.kitComponents ?? [];
      if (comps.length > 0) {
        let kitSum = Decimal.ZERO;
        let missingCompCost = false;

        for (const c of comps) {
          const cQty = Decimal.from(c.quantity);
          if (c.unitCostRs === null || c.unitCostRs === undefined) {
            missingCompCost = true;
            break;
          }
          const cCost = Decimal.from(c.unitCostRs);
          if (cCost.lte(Decimal.ZERO)) {
            missingCompCost = true;
            break;
          }
          kitSum = kitSum.add(cCost.mul(cQty));
        }

        if (missingCompCost) {
          pendingReasons.push("KIT_COMPONENT_MISSING_COST");
        } else {
          const kitTotal = kitSum.add(extra);
          if (kitTotal.gt(Decimal.ZERO)) {
            resolvedUnitCost = kitTotal.mul(safeQty);
            costOrigin = "erp_product_computed";
            costUpdatedAt = erp.updatedAt ?? null;
          }
        }
      } else {
        const fallbackKitManual = manual.add(extra);
        if (fallbackKitManual.gt(Decimal.ZERO)) {
          resolvedUnitCost = fallbackKitManual.mul(safeQty);
          costOrigin = "erp_product_computed";
          costUpdatedAt = erp.updatedAt ?? null;
          warnings.push({
            code: "KIT_WITHOUT_BOM_USING_MANUAL_COST",
            severity: "warning",
            message:
              "Este produto está marcado como Kit sem componentes BOM cadastrados; utilizando manual_cost + extra_cost do cadastro.",
          });
        }
      }
    } else if (erp.productType === "ppf_piece" || erp.usesPpfRoll) {
      const ppfUnit =
        computed && computed.gt(Decimal.ZERO) ? computed : ppfCalc.add(extra);
      if (ppfUnit.gt(Decimal.ZERO)) {
        resolvedUnitCost = ppfUnit.mul(safeQty);
        costOrigin = "erp_product_computed";
        costUpdatedAt = erp.updatedAt ?? null;
      }
    } else {
      // Produto simples (`simple`)
      const simpleUnit =
        computed && computed.gt(Decimal.ZERO) ? computed : manual.add(extra);
      if (simpleUnit.gt(Decimal.ZERO)) {
        resolvedUnitCost = simpleUnit.mul(safeQty);
        costOrigin = "erp_product_computed";
        costUpdatedAt = erp.updatedAt ?? null;
      }
    }
  }

  if (
    !resolvedUnitCost &&
    params.listingLevelManual?.costRs !== null &&
    params.listingLevelManual?.costRs !== undefined
  ) {
    const listCost = Decimal.from(params.listingLevelManual.costRs);
    if (listCost.gt(Decimal.ZERO)) {
      resolvedUnitCost = listCost;
      costOrigin = "manual";
      costUpdatedAt = params.listingLevelManual.updatedAt ?? null;
    }
  }

  // =========================================================================
  // 2. RESOLUÇÃO DO IPI (em pontos percentuais 0..100; 0% é válido quando explícito!)
  // =========================================================================
  if (
    params.simulationOverride?.ipiPctPoints !== null &&
    params.simulationOverride?.ipiPctPoints !== undefined
  ) {
    const simIpi = Decimal.from(params.simulationOverride.ipiPctPoints);
    if (simIpi.gte(Decimal.ZERO)) {
      resolvedIpiPct = simIpi;
      ipiOrigin = "simulation_override";
    }
  }

  if (
    resolvedIpiPct === null &&
    rec?.ipiPctPoints !== null &&
    rec?.ipiPctPoints !== undefined
  ) {
    const recIpi = Decimal.from(rec.ipiPctPoints);
    if (recIpi.gte(Decimal.ZERO)) {
      resolvedIpiPct = recIpi;
      ipiOrigin = rec.ipiSource;
      ipiUpdatedAt = rec.ipiUpdatedAt ?? null;
    }
  }

  if (
    resolvedIpiPct === null &&
    params.erpProduct?.productType === "kit" &&
    (params.erpProduct.kitComponents?.length ?? 0) > 0
  ) {
    const comps = params.erpProduct.kitComponents!;
    const kitExtra = Decimal.from(params.erpProduct.extraCost ?? "0");
    let totalIpiBrl = Decimal.ZERO;
    let totalCompsCost = Decimal.ZERO;
    let missingCompIpi = false;
    const distinctRates = new Set<string>();

    for (const c of comps) {
      if (
        c.ipiPctPoints === null ||
        c.ipiPctPoints === undefined ||
        c.unitCostRs === null ||
        c.unitCostRs === undefined
      ) {
        missingCompIpi = true;
        break;
      }
      const cCost = Decimal.from(c.unitCostRs);
      const cQty = Decimal.from(c.quantity);
      const cIpiPct = Decimal.from(c.ipiPctPoints);
      if (cCost.lte(Decimal.ZERO) || cIpiPct.lt(Decimal.ZERO)) {
        missingCompIpi = true;
        break;
      }

      distinctRates.add(cIpiPct.toCanonicalString());
      const lineCost = cCost.mul(cQty);
      totalCompsCost = totalCompsCost.add(lineCost);
      totalIpiBrl = totalIpiBrl.add(lineCost.mul(Decimal.fromPctPoints(cIpiPct)));
    }

    if (missingCompIpi) {
      pendingReasons.push("KIT_COMPONENT_MISSING_IPI");
    } else {
      const denominatorCost = totalCompsCost.add(kitExtra);
      if (denominatorCost.gt(Decimal.ZERO)) {
        // Preserva o valor exato em R$ do IPI dos componentes quando aplicado sobre `custo_total_kit`
        resolvedIpiPct = totalIpiBrl.div(denominatorCost).toPctPoints();
        ipiOrigin = "erp_kit_weighted";
        ipiUpdatedAt = params.erpProduct.updatedAt ?? null;

        if (params.ipiType === "saida" && distinctRates.size > 1) {
          warnings.push({
            code: "KIT_MIXED_OUTPUT_IPI_NEEDS_REVIEW",
            severity: "warning",
            message:
              "Kit na família CS (IPI de saída) possui componentes com alíquotas de IPI diferentes. Foi aplicada média ponderada pelo custo — revise ou defina a alíquota do NCM do kit.",
          });
        }
      }
    }
  }

  if (
    resolvedIpiPct === null &&
    params.listingLevelManual?.ipiPctPoints !== null &&
    params.listingLevelManual?.ipiPctPoints !== undefined
  ) {
    const listIpi = Decimal.from(params.listingLevelManual.ipiPctPoints);
    if (listIpi.gte(Decimal.ZERO)) {
      resolvedIpiPct = listIpi;
      ipiOrigin = "manual";
      ipiUpdatedAt = params.listingLevelManual.updatedAt ?? null;
    }
  }

  return {
    costRs: resolvedUnitCost ? resolvedUnitCost.toCanonicalString() : null,
    costOrigin,
    costUpdatedAt,
    ipiPctPoints: resolvedIpiPct !== null ? resolvedIpiPct.toCanonicalString() : null,
    ipiOrigin,
    ipiUpdatedAt,
    hasProtheusDivergence,
    extraWarnings: warnings,
    extraPendingReasons: pendingReasons,
  };
}
