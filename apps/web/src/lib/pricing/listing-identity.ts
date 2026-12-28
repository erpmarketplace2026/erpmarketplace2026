import { Decimal, type DecimalInput } from "./decimal";
import type {
  CalculationWarning,
  MarketplaceFeeRuleSet,
  PricingPlatform,
  SourcedValue,
} from "./types";

export interface CanonicalListingIdentity {
  platform: PricingPlatform;
  sellerId: string;
  externalItemId: string;
  externalVariationId: string;
  /**
   * Chave canônica imutável usada em simulações, overrides e vínculos:
   * `${platform}:${sellerId}:${externalItemId}:${externalVariationId}`
   */
  canonicalKey: string;
  /**
   * Chave de agrupamento visual na interface (Família User Product ou SKU).
   */
  visualGroupKey: string;
  variationPendingSync: boolean;
}

export function normalizeExternalItemId(
  platform: PricingPlatform,
  rawExternalId: string,
  sellerId?: string | null
): string {
  const trimmed = rawExternalId.trim();
  if (platform === "mercadolivre") {
    const digits = trimmed.replace(/^MLB-?/i, "").trim();
    return digits ? `MLB${digits.toUpperCase()}` : trimmed.toUpperCase();
  }

  // Shopee: em `my_listings` o formato atual é `{shop_id}.{item_id}` ou `SHP_...`
  const cleanSeller = (sellerId || "").trim();
  if (cleanSeller && trimmed.startsWith(`${cleanSeller}.`)) {
    return trimmed.slice(cleanSeller.length + 1).trim();
  }
  if (/^\d+\.\d+$/.test(trimmed)) {
    return trimmed.split(".")[1];
  }
  return trimmed;
}

export function buildCanonicalListingIdentity(params: {
  platform: PricingPlatform;
  sellerId?: string | null;
  rawExternalId: string;
  variationId?: string | null;
  familyId?: string | null;
  sku?: string | null;
  shopeeSourceHasOnlyParentItem?: boolean;
}): CanonicalListingIdentity {
  const sellerId = (params.sellerId || "").trim() || "default";
  const externalItemId = normalizeExternalItemId(
    params.platform,
    params.rawExternalId,
    params.sellerId
  );
  const externalVariationId =
    params.variationId && params.variationId.trim() !== ""
      ? params.variationId.trim()
      : "root";

  const canonicalKey = `${params.platform}:${sellerId}:${externalItemId}:${externalVariationId}`;

  const cleanFamily = params.familyId?.replace(/^LEGACY_/i, "").trim() || "";
  const cleanSku =
    params.sku && params.sku.trim() !== "" && params.sku.trim().toUpperCase() !== "SEM-SKU"
      ? params.sku.trim().toUpperCase()
      : "";

  const visualGroupKey = cleanSku
    ? `sku:${cleanSku}`
    : cleanFamily
    ? `family:${params.platform}:${sellerId}:${cleanFamily}`
    : `item:${params.platform}:${sellerId}:${externalItemId}`;

  const variationPendingSync =
    params.platform === "shopee" &&
    externalVariationId === "root" &&
    Boolean(params.shopeeSourceHasOnlyParentItem);

  return {
    platform: params.platform,
    sellerId,
    externalItemId,
    externalVariationId,
    canonicalKey,
    visualGroupKey,
    variationPendingSync,
  };
}

export interface RawListingCandidate<TPayload = unknown> {
  identity: CanonicalListingIdentity;
  sourceTable: "ml_sale_options" | "my_listings";
  payload: TPayload;
}

/**
 * Deduplica opções de venda entre a hierarquia oficial de 3 níveis do ML (`ml_sale_options`)
 * e o espelho legado (`my_listings`), priorizando SEMPRE `ml_sale_options` quando ambos existirem
 * para a mesma `canonicalKey`.
 */
export function deduplicateListingsByCanonicalIdentity<TPayload>(
  candidates: ReadonlyArray<RawListingCandidate<TPayload>>
): Array<RawListingCandidate<TPayload>> {
  const byKey = new Map<string, RawListingCandidate<TPayload>>();

  for (const item of candidates) {
    const existing = byKey.get(item.identity.canonicalKey);
    if (!existing) {
      byKey.set(item.identity.canonicalKey, item);
      continue;
    }
    if (existing.sourceTable === "my_listings" && item.sourceTable === "ml_sale_options") {
      byKey.set(item.identity.canonicalKey, item);
    }
  }

  return Array.from(byKey.values());
}

export interface ResolvedPriceSelection {
  selectedPriceRs: string;
  baseFullPriceRs: string;
  promoPriceRs: string | null;
  hasActivePromotion: boolean;
  discountPctPoints: string | null;
  modeUsed: "active_promo" | "base_full";
  promoBadgeLabel: string | null;
}

/**
 * Seleciona o preço de partida da simulação conforme Decisão 4:
 * - Padrão (`preferMode = "active_promo"`): usa o preço promocional ativo quando `0 < promoPrice < basePrice`,
 *   exibindo badge de promoção e permitindo alternar em 1 clique para `base_full`.
 */
export function resolveListingPriceForSimulation(params: {
  basePriceRs: DecimalInput;
  promoPriceRs?: DecimalInput | null;
  preferMode?: "active_promo" | "base_full";
}): ResolvedPriceSelection {
  const baseDec = Decimal.from(params.basePriceRs);
  const promoDec =
    params.promoPriceRs !== null && params.promoPriceRs !== undefined
      ? Decimal.from(params.promoPriceRs)
      : null;

  const hasPromo =
    promoDec !== null && promoDec.gt(Decimal.ZERO) && promoDec.lt(baseDec);

  const prefer = params.preferMode ?? "active_promo";
  const usePromo = hasPromo && prefer === "active_promo";
  const selected = usePromo && promoDec ? promoDec : baseDec;

  const discountPct =
    hasPromo && promoDec && baseDec.gt(Decimal.ZERO)
      ? baseDec.sub(promoDec).div(baseDec).toPctPoints().toFixed(2)
      : null;

  return {
    selectedPriceRs: selected.toFixed(2),
    baseFullPriceRs: baseDec.toFixed(2),
    promoPriceRs: hasPromo && promoDec ? promoDec.toFixed(2) : null,
    hasActivePromotion: hasPromo,
    discountPctPoints: discountPct,
    modeUsed: usePromo ? "active_promo" : "base_full",
    promoBadgeLabel:
      hasPromo && discountPct
        ? `Promoção ativa (-${Decimal.from(discountPct).formatPctPoints(0)})`
        : null,
  };
}

export interface DerivedMlFixedFeeResult {
  commissionPctPoints: SourcedValue<string>;
  fixedFeeRs: SourcedValue<string>;
  warnings: CalculationWarning[];
}

/**
 * Deriva a taxa fixa em R$ do Mercado Livre a partir de `sale_fee_amount` e `sale_fee_pct`
 * sincronizados em `ml_sale_options`.
 *
 * Unidade confirmada na auditoria (`catalog-sync.ts` linhas 1185-1194 e 1423):
 * - `sale_fee_pct` está em **pontos percentuais `0..100`** (ex.: `11.5` = 11,5%, `16.5` = 16,5%).
 * - `sale_fee_amount` foi cotado na API `/sites/MLB/listing_prices` sobre o **`active_price`**
 *   (`COALESCE(promo_price, base_price)`), NÃO sobre o `base_price` quando há promoção vigente!
 * - Como `ml_sale_options` não salva `fixed_fee` separado, o resíduo
 *   `max(0, sale_fee_amount - active_price * (sale_fee_pct / 100))` (acima de ruído de arredondamento de R$ 0,02)
 *   é rotulado obrigatoriamente como `ml_derived_estimate` (`isEstimate: true`).
 */
export function deriveMlFixedFeeFromSyncedListing(params: {
  activePriceRs: DecimalInput;
  saleFeeAmountRs: DecimalInput;
  saleFeePctPoints: DecimalInput;
  lastSyncedAt?: string | null;
}): DerivedMlFixedFeeResult {
  const activePrice = Decimal.from(params.activePriceRs);
  const feeAmount = Decimal.from(params.saleFeeAmountRs);
  const feePctPoints = Decimal.from(params.saleFeePctPoints);
  const warnings: CalculationWarning[] = [];

  if (feePctPoints.lt(Decimal.ZERO) || feePctPoints.gt(Decimal.HUNDRED)) {
    throw new RangeError(
      `sale_fee_pct fora da escala esperada de pontos percentuais (0..100): ${feePctPoints.toCanonicalString()}`
    );
  }

  const variableFee = activePrice.mul(Decimal.fromPctPoints(feePctPoints));
  const rawResidual = feeAmount.sub(variableFee);
  // Filtra ruído de arredondamento de até 2 centavos da API do ML quando não há taxa fixa
  const noiseThreshold = Decimal.from("0.02");
  const derivedFixed =
    rawResidual.gt(noiseThreshold) ? rawResidual.round(2, "HALF_UP") : Decimal.ZERO;

  const isNonZeroEstimate = derivedFixed.gt(Decimal.ZERO);
  if (isNonZeroEstimate) {
    warnings.push({
      code: "ML_DERIVED_FIXED_FEE_ESTIMATE",
      severity: "info",
      message: `Taxa fixa de ${derivedFixed.formatBRL()} derivada por estimativa a partir da tarifa total sincronizada (${feeAmount.formatBRL()} sobre preço ativo de ${activePrice.formatBRL()}).`,
    });
  }

  return {
    commissionPctPoints: {
      value: feePctPoints.toFixed(2),
      origin: "api_ml",
      updatedAt: params.lastSyncedAt ?? null,
      isEstimate: false,
    },
    fixedFeeRs: {
      value: derivedFixed.toFixed(2),
      origin: "ml_derived_estimate",
      updatedAt: params.lastSyncedAt ?? null,
      isEstimate: true,
      notes: "Derivada de sale_fee_amount - (active_price * sale_fee_pct / 100)",
    },
    warnings,
  };
}

export interface ShopeeOrdersHistoricalReference {
  ordersCount: number;
  avgCommissionPctPoints: string;
  avgShippingRs: string;
  lastOrderDate?: string | null;
}

export interface ResolvedShopeeFeeResult {
  commissionPctPoints: SourcedValue<string>;
  fixedFeeRs: SourcedValue<string>;
  sellerShippingRs: SourcedValue<string>;
  historicalReference: (ShopeeOrdersHistoricalReference & { label: string }) | null;
  warnings: CalculationWarning[];
}

/**
 * Resolve taxas de anúncios da Shopee conforme Decisão 4:
 * - Aplica a regra configurável da loja Shopee (`storeRuleSet`), rotulada explicitamente como
 *   `shopee_store_rule` (`"Regra padrão Shopee (editável)"`), incluindo taxa fixa por item.
 * - Quando houver histórico real de pedidos daquele item em `shopee_sales_orders`, anexa a média
 *   APENAS como referência rotulada (`historicalReference`), sem sobrescrever a regra em silêncio.
 */
export function resolveShopeeListingFeesFromRule(params: {
  activePriceRs: DecimalInput;
  storeRuleSet: MarketplaceFeeRuleSet;
  historicalOrdersRef?: ShopeeOrdersHistoricalReference | null;
}): ResolvedShopeeFeeResult {
  const price = Decimal.from(params.activePriceRs);
  const warnings: CalculationWarning[] = [];

  const matchedTier =
    params.storeRuleSet.tiers.find((t) => {
      const min = Decimal.from(t.minPrice);
      const max = t.maxPrice !== null ? Decimal.from(t.maxPrice) : null;
      return price.gte(min) && (max === null || price.lt(max));
    }) ?? params.storeRuleSet.tiers[params.storeRuleSet.tiers.length - 1];

  const commPct = Decimal.from(matchedTier?.commissionPctPoints ?? "20.00");
  const fixedFee = Decimal.from(matchedTier?.fixedFeeRs ?? "4.00");
  const shipping = Decimal.from(matchedTier?.sellerShippingRs ?? "0.00");

  warnings.push({
    code: "SHOPEE_RULE_FEE_ESTIMATE",
    severity: "info",
    message: `Taxas Shopee aplicadas via regra configurável da loja (${commPct.formatPctPoints()} + ${fixedFee.formatBRL()} fixo). Editável na simulação.`,
  });

  const historicalReference =
    params.historicalOrdersRef && params.historicalOrdersRef.ordersCount > 0
      ? {
          ...params.historicalOrdersRef,
          label: `Referência histórica (${params.historicalOrdersRef.ordersCount} pedidos reais): comissão média ${Decimal.from(
            params.historicalOrdersRef.avgCommissionPctPoints
          ).formatPctPoints()} | frete vendedor médio ${Decimal.from(
            params.historicalOrdersRef.avgShippingRs
          ).formatBRL()}`,
        }
      : null;

  return {
    commissionPctPoints: {
      value: commPct.toFixed(2),
      origin: "shopee_store_rule",
      updatedAt: params.storeRuleSet.updatedAt ?? null,
      isEstimate: true,
      notes: "Regra padrão Shopee (editável)",
    },
    fixedFeeRs: {
      value: fixedFee.toFixed(2),
      origin: "shopee_store_rule",
      updatedAt: params.storeRuleSet.updatedAt ?? null,
      isEstimate: true,
      notes: "Regra padrão Shopee (editável)",
    },
    sellerShippingRs: {
      value: shipping.toFixed(2),
      origin: "shopee_store_rule",
      updatedAt: params.storeRuleSet.updatedAt ?? null,
      isEstimate: true,
      notes: "Regra padrão Shopee (editável)",
    },
    historicalReference,
    warnings,
  };
}
