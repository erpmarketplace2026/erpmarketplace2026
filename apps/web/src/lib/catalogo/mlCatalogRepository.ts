import type {
  MlCatalogKpis,
  MlFamilyDbRow,
  MlSaleOptionDbRow,
  MlVariationDbRow,
  MlVariationMlbRef,
} from "@/types/ml-catalog";
import type {
  GroupedFamilyProduct,
  GroupedVariationNode,
  SellingOptionItem,
} from "@/lib/catalogo/mlGroupingEngine";
import {
  formatMlbDigits,
  getChannelLabel,
  isPremiumListingType,
  round2,
} from "@/lib/mercadolivre/catalog-sync";

/**
 * Busca 100% das linhas de uma query do Supabase/PostgREST paginando com `.range()`,
 * superando o limite padrão de 1.000 linhas por requisição que truncava catálogos grandes.
 */
export async function fetchAllSupabaseRows<T>(
  buildPageQuery: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>,
  pageSize = 1000,
  maxRows = 25000
): Promise<{ data: T[]; error: { code?: string; message?: string } | null }> {
  const allRows: T[] = [];
  let offset = 0;

  while (offset < maxRows) {
    const res = await buildPageQuery(offset, offset + pageSize - 1);
    if (res.error) {
      return { data: allRows, error: res.error };
    }
    const batch = res.data ?? [];
    allRows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return { data: allRows, error: null };
}

function sortDbSaleOptions(options: MlSaleOptionDbRow[]): MlSaleOptionDbRow[] {
  return [...options].sort((a, b) => {
    const aActive = a.status === "active" ? 0 : 1;
    const bActive = b.status === "active" ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;

    const aPremium = isPremiumListingType(a.listing_type_id) ? 1 : 0;
    const bPremium = isPremiumListingType(b.listing_type_id) ? 1 : 0;
    if (aPremium !== bPremium) return aPremium - bPremium;

    const aCatalog = a.catalog_listing ? 1 : 0;
    const bCatalog = b.catalog_listing ? 1 : 0;
    if (aCatalog !== bCatalog) return aCatalog - bCatalog;

    const aPrice = Number(a.promo_price ?? a.base_price ?? 0);
    const bPrice = Number(b.promo_price ?? b.base_price ?? 0);
    if (aPrice !== bPrice) return aPrice - bPrice;

    return a.item_id.localeCompare(b.item_id);
  });
}

/**
 * Monta a estrutura hierárquica de 3 níveis diretamente a partir das tabelas normalizadas
 * (`ml_families`, `ml_variations`, `ml_sale_options`), preservando zeros reais e lendo
 * metadados estendidos tanto de colunas dedicadas quanto do JSONB `mlbs_list`.
 */
export function buildHierarchyFromNormalizedTables(
  families: MlFamilyDbRow[],
  variations: MlVariationDbRow[],
  saleOptions: MlSaleOptionDbRow[],
  accountNameBySellerId?: Map<string, string>
): { families: GroupedFamilyProduct[]; kpis: MlCatalogKpis } {
  const optionsByVariation = new Map<string, MlSaleOptionDbRow[]>();
  for (const opt of saleOptions) {
    if (opt.status === "closed") continue;
    const list = optionsByVariation.get(opt.user_product_id) || [];
    list.push(opt);
    optionsByVariation.set(opt.user_product_id, list);
  }

  const variationsByFamily = new Map<string, MlVariationDbRow[]>();
  for (const variation of variations) {
    const list = variationsByFamily.get(variation.family_id) || [];
    list.push(variation);
    variationsByFamily.set(variation.family_id, list);
  }

  const familyProducts: GroupedFamilyProduct[] = [];

  for (const family of families) {
    if (family.status === "closed") continue;

    const rawVars = variationsByFamily.get(family.family_id) || [];
    const variationNodes: GroupedVariationNode[] = [];

    for (const variation of rawVars) {
      const sortedOpts = sortDbSaleOptions(
        optionsByVariation.get(variation.user_product_id) || []
      );
      if (sortedOpts.length === 0) continue;

      const storedRefs: MlVariationMlbRef[] = Array.isArray(variation.mlbs_list)
        ? variation.mlbs_list
        : [];
      const refByItemId = new Map<string, MlVariationMlbRef>();
      for (const ref of storedRefs) {
        if (ref?.item_id) {
          refByItemId.set(String(ref.item_id).toUpperCase(), ref);
        }
      }

      const sellingOptions: SellingOptionItem[] = sortedOpts.map((opt) => {
        const jsonRef = refByItemId.get(String(opt.item_id).toUpperCase());
        const isPremium = isPremiumListingType(opt.listing_type_id);
        const basePrice = Number(opt.base_price || 0);
        const promoPrice =
          opt.promo_price !== null && opt.promo_price !== undefined
            ? Number(opt.promo_price)
            : null;
        const hasPromo = promoPrice !== null && promoPrice > 0 && promoPrice < basePrice;
        const activePrice = hasPromo && promoPrice !== null ? promoPrice : basePrice;
        const discountPct =
          hasPromo && basePrice > 0
            ? Math.round(((basePrice - activePrice) / basePrice) * 100)
            : null;

        const visits7d = Number(opt.visits_7d || 0);
        const sales7d = Number(opt.sales_7d || 0);
        const sales30d = Number(opt.sales_30d || 0);
        const units7d = Number(opt.units_7d ?? jsonRef?.units_7d ?? sales7d);
        const units30d = Number(opt.units_30d ?? jsonRef?.units_30d ?? sales30d);

        const conversionRate =
          opt.conversion_rate_7d !== null &&
          opt.conversion_rate_7d !== undefined &&
          Number(opt.conversion_rate_7d) > 0
            ? Number(opt.conversion_rate_7d)
            : visits7d > 0
            ? round2((sales7d / visits7d) * 100)
            : 0;

        const expectedWeekly = sales30d / 4.28;
        let trend: "up" | "down" | "stable" | "neutral" = "neutral";
        if (sales7d > 0 || sales30d > 0) {
          if (sales7d > expectedWeekly * 1.15) trend = "up";
          else if (sales7d < expectedWeekly * 0.85) trend = "down";
          else trend = "stable";
        }

        const missingVideo = Boolean(opt.missing_video ?? jsonRef?.missing_video ?? false);
        const experienceStatus =
          opt.experience_status ?? jsonRef?.experience_status ?? null;
        const experienceColor =
          opt.experience_color ?? jsonRef?.experience_color ?? null;
        const experienceScoreRaw = opt.experience_score ?? jsonRef?.experience_score ?? null;
        const experienceScore =
          experienceScoreRaw !== null && experienceScoreRaw !== undefined
            ? Number(experienceScoreRaw)
            : null;

        const recommendationTitle =
          opt.recommendation_title ?? jsonRef?.recommendation_title ?? null;
        const recommendationAction =
          opt.recommendation_action ?? jsonRef?.recommendation_action ?? null;
        const recommendationButton =
          opt.recommendation_button ?? jsonRef?.recommendation_button ?? null;

        const normalizedShippingLabel = opt.free_shipping
          ? "Você oferece frete grátis"
          : opt.shipping_mode_label || "Envio por conta do comprador";

        return {
          optionKey: opt.item_id,
          listingId: opt.item_id,
          externalId: opt.item_id,
          cleanMlbDigits: formatMlbDigits(opt.item_id),
          permalink: opt.permalink,
          channelType: isPremium ? "premium" : "classic",
          channelLabel: getChannelLabel(opt.listing_type_id),
          isCatalog: Boolean(opt.catalog_listing),
          price: activePrice,
          basePrice,
          originalPrice: hasPromo ? basePrice : null,
          hasPromo,
          discountPct,
          hasWholesale: Boolean(opt.has_wholesale),
          saleFeeAmount: Number(opt.sale_fee_amount || 0),
          saleFeePct: Number(opt.sale_fee_pct || 0),
          shippingCost: Number(opt.shipping_cost_amount || 0),
          freeShipping: Boolean(opt.free_shipping),
          shippingModeLabel: normalizedShippingLabel,
          shippingType: opt.shipping_logistic_type || "padrao",
          netAmount: Number(opt.net_receive_amount || 0),
          stock: Number(variation.available_quantity || 0),
          sold: Number(opt.sold_quantity || 0),
          visits: visits7d,
          sales7d,
          units7d,
          sales30d,
          units30d,
          conversionRate,
          trend,
          trendPct: 0,
          sparkline: [],
          qualityScore:
            opt.health_score !== null && opt.health_score !== undefined
              ? Number(opt.health_score)
              : null,
          objectivesCount: Number(opt.pending_goals_count || 0),
          recommendationTitle,
          recommendationAction,
          recommendationButton,
          missingVideo,
          experienceStatus,
          experienceColor,
          experienceScore,
          status: jsonRef?.status || opt.status,
          subStatus: opt.sub_status || null,
        };
      });

      const mlbIds = sellingOptions.map((o) => ({
        externalId: o.externalId,
        cleanDigits: o.cleanMlbDigits,
        permalink: o.permalink,
        channelLabel: o.channelLabel,
        isCatalog: o.isCatalog,
        status: o.status,
      }));

      const totalSold = sellingOptions.reduce((acc, o) => acc + o.sold, 0);
      const totalVisits = sellingOptions.reduce((acc, o) => acc + o.visits, 0);
      const totalSales7d = sellingOptions.reduce((acc, o) => acc + o.sales7d, 0);
      const totalUnits7d = sellingOptions.reduce(
        (acc, o) => acc + (o.units7d ?? o.sales7d),
        0
      );
      const totalSales30d = sellingOptions.reduce((acc, o) => acc + o.sales30d, 0);
      const missingVideo = sellingOptions.some((o) => Boolean(o.missingVideo));

      variationNodes.push({
        variationKey: variation.user_product_id,
        userProductId: variation.user_product_id,
        variationName: variation.variation_name,
        sku: variation.sku,
        thumbnail: variation.thumbnail_url || null,
        stock: Number(variation.available_quantity || 0),
        totalSold,
        totalVisits,
        totalSales7d,
        totalUnits7d,
        totalSales30d,
        missingVideo,
        mlbIds,
        sellingOptions,
      });
    }

    if (variationNodes.length === 0) continue;

    variationNodes.sort((a, b) => {
      if (b.totalSales7d !== a.totalSales7d) return b.totalSales7d - a.totalSales7d;
      if (b.stock !== a.stock) return b.stock - a.stock;
      return a.variationName.localeCompare(b.variationName);
    });

    const allOptions = variationNodes.flatMap((v) => v.sellingOptions);
    // REGRA CRÍTICA: Estoque total da família soma APENAS o Nível 2 (ml_variations)
    const totalStock = variationNodes.reduce((acc, v) => acc + v.stock, 0);
    const totalSold = allOptions.reduce((acc, o) => acc + o.sold, 0);
    const totalVisits = allOptions.reduce((acc, o) => acc + o.visits, 0);
    const totalSales7d = allOptions.reduce((acc, o) => acc + o.sales7d, 0);
    const totalUnits7d = allOptions.reduce((acc, o) => acc + (o.units7d ?? o.sales7d), 0);
    const totalSales30d = allOptions.reduce((acc, o) => acc + o.sales30d, 0);

    // Quando há opções ativas e pausadas misturadas na mesma família, a faixa de preço principal prioriza as ativas
    const priceRefOptions = allOptions.some((o) => o.status === "active")
      ? allOptions.filter((o) => o.status === "active")
      : allOptions;

    const basePrices = priceRefOptions.map((o) => o.basePrice).filter((p) => p > 0);
    const currentPrices = priceRefOptions.map((o) => o.price).filter((p) => p > 0);
    const promoOptions = priceRefOptions.filter((o) => o.hasPromo);
    const promoPrices = promoOptions.map((o) => o.price).filter((p) => p > 0);
    const netAmounts = priceRefOptions.map((o) => o.netAmount);

    const minBasePrice = basePrices.length > 0 ? Math.min(...basePrices) : 0;
    const maxBasePrice = basePrices.length > 0 ? Math.max(...basePrices) : 0;
    const minPrice = currentPrices.length > 0 ? Math.min(...currentPrices) : 0;
    const maxPrice = currentPrices.length > 0 ? Math.max(...currentPrices) : 0;
    const minPromoPrice = promoPrices.length > 0 ? Math.min(...promoPrices) : minPrice;
    const maxPromoPrice = promoPrices.length > 0 ? Math.max(...promoPrices) : maxPrice;
    const minNetAmount = netAmounts.length > 0 ? Math.min(...netAmounts) : 0;
    const maxNetAmount = netAmounts.length > 0 ? Math.max(...netAmounts) : 0;

    const scoredOptions = allOptions.filter(
      (o): o is SellingOptionItem & { qualityScore: number } =>
        typeof o.qualityScore === "number"
    );
    const avgQualityScore =
      scoredOptions.length > 0
        ? Math.round(
            scoredOptions.reduce((acc, o) => acc + o.qualityScore, 0) / scoredOptions.length
          )
        : null;

    // Objetivos únicos consolidados na família (evita multiplicar objetivos compartilhados de User Product)
    const totalObjectives = variationNodes.reduce((acc, v) => {
      const maxInVar = v.sellingOptions.reduce(
        (m, o) => Math.max(m, o.objectivesCount),
        0
      );
      return acc + maxInVar;
    }, 0);

    const inactiveVariationsCount = variationNodes.filter(
      (v) => v.stock === 0 || v.sellingOptions.every((o) => o.status !== "active")
    ).length;

    const activeOptionsCount = allOptions.filter((o) => o.status === "active").length;
    const pausedOptionsCount = allOptions.filter((o) => o.status !== "active").length;
    const pendingActionOptionsCount = allOptions.filter(
      (o) =>
        o.status === "under_review" ||
        o.status === "inactive" ||
        o.status === "payment_required" ||
        Boolean(o.subStatus && o.subStatus.includes("waiting_for_patch")) ||
        o.objectivesCount > 0
    ).length;

    const conversionRate =
      totalVisits > 0 ? round2((totalSales7d / totalVisits) * 100) : 0;

    const expectedWeekly = totalSales30d / 4.28;
    let trend: "up" | "down" | "stable" | "neutral" = "neutral";
    if (totalSales7d > 0 || totalSales30d > 0) {
      if (totalSales7d > expectedWeekly * 1.15) trend = "up";
      else if (totalSales7d < expectedWeekly * 0.85) trend = "down";
      else trend = "stable";
    }

    const distinctThumbs = Array.from(
      new Set(
        [
          family.thumbnail_url,
          ...variationNodes.map((v) => v.thumbnail),
        ].filter((t): t is string => Boolean(t && t.trim() !== ""))
      )
    );

    const primarySku =
      variationNodes.find((v) => v.sku && v.sku !== "SEM-SKU")?.sku || "SEM-SKU";
    const primaryStatus = allOptions.some((o) => o.status === "active")
      ? "active"
      : allOptions.some((o) => o.status === "under_review")
      ? "under_review"
      : "paused";
    const shippingType = allOptions.some((o) => o.shippingType === "ml_full")
      ? "ml_full"
      : allOptions[0]?.shippingType || "padrao";

    const sellerIdStr = String(family.seller_id || "").trim();
    const resolvedStoreName =
      (sellerIdStr && accountNameBySellerId?.get(sellerIdStr)) || "Mercado Livre";

    familyProducts.push({
      groupKey: `${sellerIdStr}:${family.family_id}`,
      familyId: family.family_id.replace(/^LEGACY_/i, ""),
      isOfficialFamilyId: family.is_official_family_id,
      isSingleVariation: variationNodes.length === 1,
      platform: "mercadolivre",
      sellerId: sellerIdStr || null,
      storeKey: sellerIdStr ? `mercadolivre:${sellerIdStr}` : undefined,
      storeName: resolvedStoreName,
      familyTitle: family.title,
      primarySku,
      thumbnail: distinctThumbs[0] || null,
      collageThumbnails: distinctThumbs.slice(0, 4),
      extraPhotosCount: Math.max(0, variationNodes.length - 3),
      totalStock,
      totalSold,
      totalVisits,
      totalSales7d,
      totalUnits7d,
      totalSales30d,
      conversionRate,
      trend,
      trendPct: 0,
      sparklinePoints: [],
      minBasePrice,
      maxBasePrice,
      minPromoPrice,
      maxPromoPrice,
      minPrice,
      maxPrice,
      hasPromoInFamily: promoOptions.length > 0,
      hasWholesaleInFamily: allOptions.some((o) => o.hasWholesale),
      hasClassic: priceRefOptions.some((o) => o.channelType === "classic"),
      hasPremium: priceRefOptions.some((o) => o.channelType === "premium"),
      hasBothChannels:
        priceRefOptions.some((o) => o.channelType === "classic") &&
        priceRefOptions.some((o) => o.channelType === "premium"),
      hasCatalog: allOptions.some((o) => o.isCatalog),
      hasFreeShipping: priceRefOptions.some((o) => o.freeShipping),
      hasBuyerShipping: priceRefOptions.some((o) => !o.freeShipping),
      maxSaleFee:
        priceRefOptions.length > 0
          ? Math.max(...priceRefOptions.map((o) => o.saleFeeAmount))
          : 0,
      maxShippingCost:
        priceRefOptions.length > 0
          ? Math.max(...priceRefOptions.map((o) => o.shippingCost))
          : 0,
      minNetAmount,
      maxNetAmount,
      avgQualityScore,
      totalObjectives,
      inactiveVariationsCount,
      activeOptionsCount,
      pausedOptionsCount,
      pendingActionOptionsCount,
      primaryStatus,
      shippingType,
      allListings: [],
      variations: variationNodes,
    });
  }

  // Ordenação padrão igual ao Mercado Livre: Ativos primeiro → Maior giro 7d → Maior visitas → Título
  familyProducts.sort((a, b) => {
    const aAct = a.primaryStatus === "active" ? 0 : 1;
    const bAct = b.primaryStatus === "active" ? 0 : 1;
    if (aAct !== bAct) return aAct - bAct;
    if (b.totalSales7d !== a.totalSales7d) return b.totalSales7d - a.totalSales7d;
    if (b.totalVisits !== a.totalVisits) return b.totalVisits - a.totalVisits;
    return a.familyTitle.localeCompare(b.familyTitle);
  });

  const totalFamilies = familyProducts.length;
  const totalVariations = familyProducts.reduce((acc, f) => acc + f.variations.length, 0);
  const allLoadedOptions = familyProducts.flatMap((f) =>
    f.variations.flatMap((v) => v.sellingOptions)
  );
  const totalSaleOptions = allLoadedOptions.length;
  const activeSaleOptions = allLoadedOptions.filter((o) => o.status === "active").length;
  const pausedSaleOptions = allLoadedOptions.filter((o) => o.status !== "active").length;
  const pendingActionOptions = allLoadedOptions.filter(
    (o) =>
      o.status === "under_review" ||
      o.status === "inactive" ||
      o.status === "payment_required" ||
      Boolean(o.subStatus && o.subStatus.includes("waiting_for_patch")) ||
      o.objectivesCount > 0
  ).length;
  const totalStock = familyProducts.reduce((acc, f) => acc + f.totalStock, 0);
  const totalVisits7d = allLoadedOptions.reduce((acc, o) => acc + o.visits, 0);
  const totalSales7d = allLoadedOptions.reduce((acc, o) => acc + o.sales7d, 0);
  const totalUnits7d = allLoadedOptions.reduce(
    (acc, o) => acc + (o.units7d ?? o.sales7d),
    0
  );
  const totalSales30d = allLoadedOptions.reduce((acc, o) => acc + o.sales30d, 0);
  const overallConversion7d =
    totalVisits7d > 0 ? round2((totalSales7d / totalVisits7d) * 100) : 0;
  const activeForAvg =
    activeSaleOptions > 0
      ? allLoadedOptions.filter((o) => o.status === "active")
      : allLoadedOptions;
  const avgNetReceive =
    activeForAvg.length > 0
      ? round2(
          activeForAvg.reduce((acc, o) => acc + o.netAmount, 0) / activeForAvg.length
        )
      : 0;

  return {
    families: familyProducts,
    kpis: {
      totalFamilies,
      totalVariations,
      totalSaleOptions,
      activeSaleOptions,
      pausedSaleOptions,
      pendingActionOptions,
      totalStock,
      totalVisits7d,
      totalSales7d,
      totalUnits7d,
      totalSales30d,
      overallConversion7d,
      avgNetReceive,
    },
  };
}
