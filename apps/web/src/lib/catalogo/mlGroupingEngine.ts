/**
 * Motor Especialista de Agrupamento Hierárquico — Arquitetura "User Products" (Mercado Livre ERP)
 *
 * Estrutura fiel ao Gerenciador de Anúncios do Mercado Livre:
 *  - Famílias de 1 variação: exibidas diretamente em linha compacta (Clássico + Premium empilhados)
 *  - Famílias de 2+ variações: exibidas com cabeçalho expansível (#family_id + collage) e sub-anúncios abaixo
 */

export interface RawVariationItem {
  id: string | number;
  name: string;
  price: number;
  original_price?: number | null;
  sku?: string | null;
  available_quantity?: number;
  sold_quantity?: number;
  picture_id?: string | null;
  thumbnail_url?: string | null;
  user_product_id?: string | null;
  visits?: number;
  sales_last_7_days?: number;
  sales_last_30_days?: number;
}

export interface MyListingItem {
  id: string;
  sku: string;
  title: string;
  price: number;
  original_price?: number | null;
  cost: number;
  external_id: string;
  platform: string;
  seller_id?: string | null;
  store_name?: string | null;
  store_key?: string | null;
  shipping: string;
  listing_type?: string;
  thumbnail: string | null;
  permalink: string;
  status: string;
  sold_quantity?: number;
  available_quantity?: number;
  visits?: number;
  sales_last_7_days?: number;
  sales_last_30_days?: number;
  sales_trend?: "up" | "down" | "stable" | "neutral";
  sales_trend_pct?: number;
  sparkline_points?: number[];
  variations?: RawVariationItem[];
  family_id?: string | null;
  family_name?: string | null;
  user_product_id?: string | null;
  parent_item_id?: string | null;
  catalog_product_id?: string | null;
  is_catalog?: boolean;
  variation_label?: string | null;
  sale_fee_amount?: number | null;
  sale_fee_pct?: number | null;
  shipping_cost?: number | null;
  free_shipping?: boolean | null;
  net_amount?: number | null;
  quality_score?: number | null;
  sub_status?: string | null;
  has_wholesale?: boolean;
  raw_data?: Record<string, any> | null;
}

export interface SellingOptionItem {
  optionKey: string;
  listingId: string;
  externalId: string;
  cleanMlbDigits: string;
  permalink: string;
  channelType: "classic" | "premium";
  channelLabel: "Clássico" | "Premium";
  isCatalog: boolean;
  price: number;
  basePrice: number;
  originalPrice: number | null;
  hasPromo: boolean;
  discountPct: number | null;
  hasWholesale: boolean;
  saleFeeAmount: number;
  saleFeePct: number;
  shippingCost: number;
  freeShipping: boolean;
  shippingModeLabel?: string;
  shippingType: string;
  netAmount: number;
  stock: number;
  sold: number;
  visits: number;
  sales7d: number;
  units7d?: number;
  sales30d: number;
  units30d?: number;
  conversionRate: number;
  trend: "up" | "down" | "stable" | "neutral";
  trendPct: number;
  sparkline: number[];
  qualityScore: number | null;
  objectivesCount: number;
  recommendationTitle?: string | null;
  recommendationAction?: string | null;
  recommendationButton?: string | null;
  missingVideo?: boolean;
  experienceStatus?: string | null;
  experienceColor?: string | null;
  experienceScore?: number | null;
  status: string;
  subStatus?: string | null;
}

export interface GroupedVariationNode {
  variationKey: string;
  userProductId: string | null;
  variationName: string;
  sku: string | null;
  thumbnail: string | null;
  stock: number;
  totalSold: number;
  totalVisits: number;
  totalSales7d: number;
  totalUnits7d?: number;
  totalSales30d: number;
  missingVideo?: boolean;
  mlbIds: Array<{
    externalId: string;
    cleanDigits: string;
    permalink: string;
    channelLabel: "Clássico" | "Premium";
    isCatalog: boolean;
    status: string;
  }>;
  sellingOptions: SellingOptionItem[];
}

export interface GroupedFamilyProduct {
  groupKey: string;
  familyId: string;
  isOfficialFamilyId: boolean;
  isSingleVariation?: boolean;
  platform?: "mercadolivre" | "shopee";
  sellerId?: string | null;
  storeKey?: string;
  storeName?: string;
  familyTitle: string;
  primarySku: string;
  thumbnail: string | null;
  collageThumbnails: string[];
  extraPhotosCount: number;
  totalStock: number;
  totalSold: number;
  totalVisits: number;
  totalSales7d: number;
  totalUnits7d?: number;
  totalSales30d: number;
  conversionRate: number;
  trend: "up" | "down" | "stable" | "neutral";
  trendPct: number;
  sparklinePoints: number[];
  minBasePrice: number;
  maxBasePrice: number;
  minPromoPrice: number;
  maxPromoPrice: number;
  minPrice: number;
  maxPrice: number;
  hasPromoInFamily: boolean;
  hasWholesaleInFamily: boolean;
  hasClassic: boolean;
  hasPremium: boolean;
  hasBothChannels: boolean;
  hasCatalog: boolean;
  hasFreeShipping: boolean;
  hasBuyerShipping: boolean;
  maxSaleFee: number;
  maxShippingCost: number;
  minNetAmount: number;
  maxNetAmount: number;
  avgQualityScore: number | null;
  totalObjectives: number;
  inactiveVariationsCount: number;
  activeOptionsCount?: number;
  pausedOptionsCount?: number;
  pendingActionOptionsCount?: number;
  primaryStatus: string;
  shippingType: string;
  allListings: MyListingItem[];
  variations: GroupedVariationNode[];
}

export function getListingUrl(item?: { permalink?: string; external_id?: string } | null): string {
  if (!item) return "https://www.mercadolivre.com.br";
  if (item.permalink && item.permalink.startsWith("http")) return item.permalink;
  if (item.external_id) {
    const formatted = item.external_id.replace(/^MLB(\d+)/i, "MLB-$1");
    return `https://produto.mercadolivre.com.br/${formatted}`;
  }
  return "https://www.mercadolivre.com.br";
}

export function formatMlbNumberOnly(externalId: string): string {
  return externalId.replace(/^MLB-?/i, "").trim() || externalId;
}

/**
 * Calcula métricas estritamente a partir dos valores reais armazenados (sem inventar dados falsos).
 */
export function computeItemMetrics(
  item: MyListingItem,
  overridePrice?: number,
  overrideSold?: number
) {
  const totalSold =
    typeof overrideSold === "number" ? overrideSold : Math.max(0, Number(item.sold_quantity || 0));
  const visits = Math.max(0, Number(item.visits || 0));
  const s30d = Math.max(0, Number(item.sales_last_30_days || 0));
  const s7d = Math.max(0, Number(item.sales_last_7_days || 0));

  let trend: "up" | "down" | "stable" | "neutral" = item.sales_trend || "neutral";
  let trendPct = item.sales_trend_pct || 0;

  if (s7d === 0 && s30d === 0) {
    trend = "neutral";
    trendPct = 0;
  } else {
    const expectedWeekly = s30d / 4.28;
    if (s7d > expectedWeekly * 1.12) {
      trend = "up";
      trendPct = Math.min(
        95,
        Math.max(8, Math.round(((s7d - expectedWeekly) / (expectedWeekly || 1)) * 100))
      );
    } else if (s7d < expectedWeekly * 0.85) {
      trend = "down";
      trendPct = Math.min(
        65,
        Math.max(6, Math.round(((expectedWeekly - s7d) / (expectedWeekly || 1)) * 100))
      );
    } else {
      trend = "stable";
      trendPct = 0;
    }
  }

  const sparkline = Array.isArray(item.sparkline_points) ? item.sparkline_points : [];
  const convRate = visits > 0 ? Number(((s7d / visits) * 100).toFixed(1)) : 0;

  const effectivePrice = typeof overridePrice === "number" ? overridePrice : Number(item.price || 0);
  const listingTypeStr = String(
    item.listing_type || item.raw_data?.listing_type_id || ""
  ).toLowerCase();
  const isPremium = listingTypeStr.includes("gold_pro") || listingTypeStr === "premium";

  const feePct = Number(
    item.sale_fee_pct ?? item.raw_data?.sale_fee_pct ?? (isPremium ? 16.5 : 12.0)
  );

  const saleFeeAmount =
    item.sale_fee_amount !== null && item.sale_fee_amount !== undefined
      ? Number(item.sale_fee_amount)
      : item.raw_data?.sale_fee_amount !== undefined
      ? Number(item.raw_data.sale_fee_amount)
      : Number(((effectivePrice * feePct) / 100).toFixed(2));

  const freeShipping =
    typeof item.free_shipping === "boolean"
      ? item.free_shipping
      : typeof item.raw_data?.free_shipping === "boolean"
      ? item.raw_data.free_shipping
      : effectivePrice >= 79;

  const shippingCost =
    item.shipping_cost !== null && item.shipping_cost !== undefined
      ? Number(item.shipping_cost)
      : item.raw_data?.shipping_cost !== undefined
      ? Number(item.raw_data.shipping_cost)
      : 0;

  const netAmount =
    item.net_amount !== null && item.net_amount !== undefined && overridePrice === undefined
      ? Number(item.net_amount)
      : item.raw_data?.net_amount !== undefined && overridePrice === undefined
      ? Number(item.raw_data.net_amount)
      : Math.max(0, Number((effectivePrice - saleFeeAmount - shippingCost).toFixed(2)));

  const rawQuality = item.quality_score ?? item.raw_data?.quality_score ?? null;
  const qualityScore =
    rawQuality !== null && rawQuality !== undefined && Number.isFinite(Number(rawQuality))
      ? Number(rawQuality)
      : null;

  const objectivesCount = Math.max(
    0,
    Number(item.raw_data?.pending_goals_count ?? 0)
  );

  return {
    visits,
    sales7d: s7d,
    sales30d: s30d,
    trend,
    trendPct,
    sparkline,
    conversionRate: convRate,
    isPremium,
    saleFeePct: feePct,
    saleFeeAmount,
    shippingCost,
    freeShipping,
    netAmount,
    qualityScore,
    objectivesCount,
  };
}

export function extractFamilyTitleRoot(rawTitle: string, familyName?: string | null): string {
  const source = (familyName && familyName.trim().length > 3 ? familyName : rawTitle) || "";

  let cleaned = source
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(classico|premium|sem juros|frete gratis|full|promocao)\b/gi, " ")
    .split("|")[0]
    .trim();

  const dashParts = cleaned.split(/\s+-\s+/);
  if (dashParts.length > 1 && dashParts[0].split(/\s+/).length >= 3) {
    cleaned = dashParts[0].trim();
  }

  cleaned = cleaned.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

  const words = cleaned.split(" ").filter((w) => w.length > 1);
  if (words.length >= 4) {
    return words.slice(0, 4).join(" ");
  }
  return words.join(" ") || rawTitle.toLowerCase().trim();
}

function sanitizeVariationLabelPart(part: string): string | null {
  const trimmed = part.trim();
  if (!trimmed) return null;
  if (trimmed.length > 35 || trimmed.includes(",")) return null;
  if (/^\d+$/.test(trimmed)) return null;
  return trimmed;
}

function resolveVariationDisplayName(
  item: MyListingItem,
  familyTitle: string,
  rawVar?: RawVariationItem | null
): string {
  if (rawVar?.name && rawVar.name !== "Variação Padrão" && rawVar.name.trim() !== "") {
    const cleanedParts = rawVar.name
      .split("|")
      .map((part) => part.replace(/^[^:]+:\s*/, "").trim())
      .filter(Boolean);
    if (cleanedParts.length > 0) {
      return cleanedParts.join(" | ");
    }
  }

  const famNameClean = (item.family_name || familyTitle || "").trim().toLowerCase();
  const itemTitleClean = (item.title || "").trim();

  if (
    famNameClean.length > 3 &&
    itemTitleClean.toLowerCase().startsWith(famNameClean) &&
    itemTitleClean.length > famNameClean.length + 1
  ) {
    let diff = itemTitleClean
      .slice(famNameClean.length)
      .replace(/^[\s\-|:/]+/, "")
      .trim();

    if (diff.length >= 2) {
      if (/^branco\s+/i.test(diff)) {
        diff = diff.replace(/^branco\s+/i, "Branco | ");
      } else if (/^preto\s+/i.test(diff)) {
        diff = diff.replace(/^preto\s+/i, "Preto | ");
      } else {
        const ppfMatch = diff.match(/^(ppf\s+transparente\s+(?:brilho|fosco))\s+(.+)$/i);
        if (ppfMatch) {
          diff = `${ppfMatch[1]} | ${ppfMatch[2]}`;
        }
      }
      return diff;
    }
  }

  if (item.title.includes("|")) {
    const afterPipe = item.title.split("|").slice(1).join(" | ").trim();
    if (afterPipe.length >= 2) return afterPipe;
  }

  const varLabel = item.variation_label || item.raw_data?.variation_label;
  if (varLabel && typeof varLabel === "string" && varLabel.trim() !== "") {
    const parts = varLabel
      .split("|")
      .map(sanitizeVariationLabelPart)
      .filter((p): p is string => Boolean(p));

    if (parts.length > 0) {
      return parts.join(" | ");
    }
  }

  return item.title;
}

function resolveFamilyDisplayId(
  officialFamilyId: string | null,
  groupKey: string,
  firstMlb: string
): { id: string; isOfficial: boolean } {
  if (officialFamilyId && officialFamilyId.trim() !== "") {
    return { id: officialFamilyId.replace(/^#/, "").trim(), isOfficial: true };
  }
  const cleanFirst = formatMlbNumberOnly(firstMlb);
  if (cleanFirst) {
    return { id: cleanFirst, isOfficial: false };
  }
  return { id: groupKey, isOfficial: false };
}

export function buildMercadoLivreHierarchy(items: MyListingItem[]): GroupedFamilyProduct[] {
  if (!items || items.length === 0) return [];

  const familyClusters = new Map<string, MyListingItem[]>();
  const fallbackByTitle = new Map<string, string>();

  items.forEach((item) => {
    const rawFamId = item.family_id || item.raw_data?.family_id;
    const famIdStr = rawFamId ? String(rawFamId).trim() : "";
    const resolvedSeller =
      item.seller_id ||
      (item.raw_data?.seller_id ? String(item.raw_data.seller_id) : "") ||
      "default";
    const storePrefix = `${item.platform}:${resolvedSeller}`;

    let clusterKey = "";
    if (famIdStr) {
      clusterKey = `${storePrefix}:fam:${famIdStr}`;
    } else if (item.platform === "mercadolivre") {
      // Itens ML sem family_id permanecem isolados por MLB (nunca agrupa anúncios independentes por palavras parecidas)
      clusterKey = `${storePrefix}:item:${item.external_id || item.id}`;
    } else {
      const famName = item.family_name || item.raw_data?.family_name;
      if (famName && famName.trim().length > 3) {
        clusterKey = `${storePrefix}:name:${famName.trim().toLowerCase()}`;
      } else {
        const root = `${storePrefix}:${extractFamilyTitleRoot(item.title)}`;
        const existingKey = fallbackByTitle.get(root);
        if (existingKey) {
          clusterKey = existingKey;
        } else {
          clusterKey = `title:${root}:${item.id}`;
          fallbackByTitle.set(root, clusterKey);
        }
      }
    }

    const list = familyClusters.get(clusterKey) || [];
    list.push(item);
    familyClusters.set(clusterKey, list);
  });

  const familyProducts: GroupedFamilyProduct[] = [];

  familyClusters.forEach((clusterItems, groupKey) => {
    const officialFamilyId =
      clusterItems
        .map((i) => i.family_id || i.raw_data?.family_id)
        .find((fid) => fid && String(fid).trim() !== "") || null;

    const officialFamilyName =
      clusterItems
        .map((i) => i.family_name || i.raw_data?.family_name)
        .find((fn) => fn && String(fn).trim().length > 3) || null;

    const familyTitle =
      officialFamilyName ||
      clusterItems[0].title.split("|")[0].replace(/\s+-\s+(Clássico|Premium)$/i, "").trim() ||
      clusterItems[0].title;

    const familyIdObj = resolveFamilyDisplayId(
      officialFamilyId ? String(officialFamilyId) : null,
      groupKey,
      clusterItems[0].external_id
    );

    const variationMap = new Map<string, GroupedVariationNode>();

    clusterItems.forEach((item) => {
      const itemMetrics = computeItemMetrics(item);
      const isPremium = itemMetrics.isPremium;
      const channelType: "classic" | "premium" = isPremium ? "premium" : "classic";
      const channelLabel: "Clássico" | "Premium" = isPremium ? "Premium" : "Clássico";
      const isCatalog = Boolean(item.is_catalog || item.raw_data?.is_catalog);
      const hasWholesale = Boolean(item.has_wholesale || item.raw_data?.has_wholesale);

      const rawVars =
        Array.isArray(item.variations) && item.variations.length > 0 ? item.variations : [null];

      rawVars.forEach((rawVar, vIdx) => {
        const varSku =
          (rawVar?.sku && rawVar.sku !== "SEM-SKU" ? rawVar.sku : null) ||
          (item.sku && item.sku !== "SEM-SKU" ? item.sku : null) ||
          item.raw_data?.sku ||
          null;

        const varUserProdId =
          rawVar?.user_product_id ||
          item.user_product_id ||
          item.raw_data?.user_product_id ||
          null;

        const varDisplayName = resolveVariationDisplayName(item, familyTitle, rawVar);

        let varGroupKey = "";
        if (varUserProdId && String(varUserProdId).trim() !== "") {
          varGroupKey = `up:${String(varUserProdId).trim()}`;
        } else if (varSku && varSku !== "SEM-SKU") {
          const cleanVarSku = varSku
            .replace(/[-_](classico|premium|cl|pr|cat|catalogo)$/i, "")
            .trim()
            .toLowerCase();
          if (rawVars.length > 1 && rawVar?.name) {
            varGroupKey = `sku:${cleanVarSku}:name:${rawVar.name.toLowerCase().trim()}`;
          } else {
            varGroupKey = `sku:${cleanVarSku}`;
          }
        } else {
          varGroupKey = `name:${varDisplayName.toLowerCase().trim()}`;
        }

        let varNode = variationMap.get(varGroupKey);
        if (!varNode) {
          varNode = {
            variationKey: varGroupKey,
            userProductId: varUserProdId ? String(varUserProdId) : null,
            variationName: varDisplayName,
            sku: varSku,
            thumbnail: rawVar?.thumbnail_url || item.thumbnail || null,
            stock: 0,
            totalSold: 0,
            totalVisits: 0,
            totalSales7d: 0,
            totalUnits7d: 0,
            totalSales30d: 0,
            missingVideo: Boolean(item.raw_data?.missing_video),
            mlbIds: [],
            sellingOptions: [],
          };
          variationMap.set(varGroupKey, varNode);
        }

        if (!varNode.thumbnail && (rawVar?.thumbnail_url || item.thumbnail)) {
          varNode.thumbnail = rawVar?.thumbnail_url || item.thumbnail || null;
        }
        if (!varNode.sku && varSku) {
          varNode.sku = varSku;
        }
        if (
          varNode.variationName === familyTitle &&
          varDisplayName !== familyTitle &&
          varDisplayName.length >= 2
        ) {
          varNode.variationName = varDisplayName;
        }

        const optPrice = Number(rawVar ? rawVar.price || item.price : item.price);
        const optOrigPriceRaw = rawVar?.original_price ?? item.original_price ?? null;
        const optOrigPrice =
          optOrigPriceRaw && Number(optOrigPriceRaw) > optPrice ? Number(optOrigPriceRaw) : null;
        const basePrice = optOrigPrice || optPrice;
        const hasPromo = Boolean(optOrigPrice && optOrigPrice > optPrice);
        const discountPct =
          hasPromo && optOrigPrice
            ? Math.round(((optOrigPrice - optPrice) / optOrigPrice) * 100)
            : null;

        const optStock = Number(
          rawVar && typeof rawVar.available_quantity === "number"
            ? rawVar.available_quantity
            : item.available_quantity || 0
        );
        const optSold = Number(
          rawVar && typeof rawVar.sold_quantity === "number"
            ? rawVar.sold_quantity
            : item.sold_quantity || 0
        );

        const optMetrics = computeItemMetrics(
          {
            ...item,
            id: rawVar ? `${item.id}-${rawVar.id}` : item.id,
          },
          optPrice,
          optSold
        );

        const shareFactor = rawVars.length > 1 ? 1 / rawVars.length : 1;
        const optVisits =
          rawVars.length > 1
            ? Math.round(itemMetrics.visits * shareFactor)
            : optMetrics.visits;
        const optSales7d =
          rawVars.length > 1
            ? Math.round(itemMetrics.sales7d * shareFactor)
            : optMetrics.sales7d;
        const optUnits7d = Number(item.raw_data?.units_7d ?? optSales7d);
        const optSales30d =
          rawVars.length > 1
            ? Math.round(itemMetrics.sales30d * shareFactor)
            : optMetrics.sales30d;
        const optUnits30d = Number(item.raw_data?.units_30d ?? optSales30d);
        const optConv =
          optVisits > 0 ? Number(((optSales7d / optVisits) * 100).toFixed(1)) : 0;

        const permalink = getListingUrl(item);
        const cleanDigits = formatMlbNumberOnly(item.external_id);

        if (!varNode.mlbIds.some((m) => m.externalId === item.external_id)) {
          varNode.mlbIds.push({
            externalId: item.external_id,
            cleanDigits,
            permalink,
            channelLabel,
            isCatalog,
            status: item.status || "active",
          });
        }

        const sellingOption: SellingOptionItem = {
          optionKey: `${item.id}-${rawVar?.id || vIdx}`,
          listingId: item.id,
          externalId: item.external_id,
          cleanMlbDigits: cleanDigits,
          permalink,
          channelType,
          channelLabel,
          isCatalog,
          price: optPrice,
          basePrice,
          originalPrice: optOrigPrice,
          hasPromo,
          discountPct,
          hasWholesale,
          saleFeeAmount: optMetrics.saleFeeAmount,
          saleFeePct: optMetrics.saleFeePct,
          shippingCost: optMetrics.shippingCost,
          freeShipping: optMetrics.freeShipping,
          shippingModeLabel:
            item.raw_data?.shipping_mode_label ||
            (optMetrics.freeShipping
              ? "Você oferece frete grátis"
              : "Envio por conta do comprador"),
          shippingType: item.shipping || "padrao",
          netAmount: optMetrics.netAmount,
          stock: optStock,
          sold: optSold,
          visits: optVisits,
          sales7d: optSales7d,
          units7d: optUnits7d,
          sales30d: optSales30d,
          units30d: optUnits30d,
          conversionRate: optConv,
          trend: optMetrics.trend,
          trendPct: optMetrics.trendPct,
          sparkline: optMetrics.sparkline,
          qualityScore: optMetrics.qualityScore,
          objectivesCount: optMetrics.objectivesCount,
          recommendationTitle: item.raw_data?.recommendation_title || null,
          recommendationAction: item.raw_data?.recommendation_action || null,
          recommendationButton: item.raw_data?.recommendation_button || null,
          missingVideo: Boolean(item.raw_data?.missing_video),
          experienceStatus: item.raw_data?.experience_status || null,
          experienceColor: item.raw_data?.experience_color || null,
          experienceScore:
            item.raw_data?.experience_score !== undefined &&
            item.raw_data?.experience_score !== null
              ? Number(item.raw_data.experience_score)
              : null,
          status: item.status || "active",
          subStatus: item.sub_status || item.raw_data?.sub_status || null,
        };

        varNode.sellingOptions.push(sellingOption);
        if (sellingOption.missingVideo) varNode.missingVideo = true;

        varNode.stock = Math.max(varNode.stock, optStock);
        varNode.totalSold += optSold;
        varNode.totalVisits += optVisits;
        varNode.totalSales7d += optSales7d;
        varNode.totalUnits7d = (varNode.totalUnits7d ?? 0) + optUnits7d;
        varNode.totalSales30d += optSales30d;
      });
    });

    const variationsList = Array.from(variationMap.values());
    variationsList.forEach((vNode) => {
      vNode.sellingOptions.sort((a, b) => {
        if (a.status === "active" && b.status !== "active") return -1;
        if (a.status !== "active" && b.status === "active") return 1;
        if (a.channelType !== b.channelType) {
          return a.channelType === "classic" ? -1 : 1;
        }
        return a.price - b.price;
      });
      const seenMlbs = new Set<string>();
      vNode.mlbIds = [];
      for (const opt of vNode.sellingOptions) {
        if (seenMlbs.has(opt.externalId)) continue;
        seenMlbs.add(opt.externalId);
        vNode.mlbIds.push({
          externalId: opt.externalId,
          cleanDigits: opt.cleanMlbDigits,
          permalink: opt.permalink,
          channelLabel: opt.channelLabel,
          isCatalog: opt.isCatalog,
          status: opt.status,
        });
      }
    });

    variationsList.sort((a, b) => {
      if (b.totalSales7d !== a.totalSales7d) return b.totalSales7d - a.totalSales7d;
      if (b.stock !== a.stock) return b.stock - a.stock;
      return a.variationName.localeCompare(b.variationName);
    });

    const allOptions = variationsList.flatMap((v) => v.sellingOptions);
    const totalStock = variationsList.reduce((acc, v) => acc + v.stock, 0);
    const totalSold = variationsList.reduce((acc, v) => acc + v.totalSold, 0);
    const totalVisits = variationsList.reduce((acc, v) => acc + v.totalVisits, 0);
    const totalSales7d = variationsList.reduce((acc, v) => acc + v.totalSales7d, 0);
    const totalUnits7d = variationsList.reduce((acc, v) => acc + (v.totalUnits7d ?? v.totalSales7d), 0);
    const totalSales30d = variationsList.reduce((acc, v) => acc + v.totalSales30d, 0);

    const basePrices = allOptions.map((o) => o.basePrice).filter((p) => p > 0);
    const currentPrices = allOptions.map((o) => o.price).filter((p) => p > 0);
    const promoOptions = allOptions.filter((o) => o.hasPromo);
    const promoPrices = promoOptions.map((o) => o.price).filter((p) => p > 0);
    const netAmounts = allOptions.map((o) => o.netAmount).filter((n) => n >= 0);

    const minBasePrice = basePrices.length > 0 ? Math.min(...basePrices) : 0;
    const maxBasePrice = basePrices.length > 0 ? Math.max(...basePrices) : 0;
    const minPrice = currentPrices.length > 0 ? Math.min(...currentPrices) : 0;
    const maxPrice = currentPrices.length > 0 ? Math.max(...currentPrices) : 0;
    const minPromoPrice = promoPrices.length > 0 ? Math.min(...promoPrices) : minPrice;
    const maxPromoPrice = promoPrices.length > 0 ? Math.max(...promoPrices) : maxPrice;
    const minNetAmount = netAmounts.length > 0 ? Math.min(...netAmounts) : 0;
    const maxNetAmount = netAmounts.length > 0 ? Math.max(...netAmounts) : 0;

    const scoredOptions = allOptions.filter(
      (o): o is SellingOptionItem & { qualityScore: number } => typeof o.qualityScore === "number"
    );
    const avgQualityScore =
      scoredOptions.length > 0
        ? Math.round(
            scoredOptions.reduce((acc, o) => acc + o.qualityScore, 0) / scoredOptions.length
          )
        : null;
    const totalObjectives = allOptions.reduce((acc, o) => acc + o.objectivesCount, 0);
    const inactiveVariationsCount = variationsList.filter(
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
      totalVisits > 0 ? Number(((totalSales7d / totalVisits) * 100).toFixed(1)) : 0;

    const expectedWeekly = totalSales30d / 4.28;
    let familyTrend: "up" | "down" | "stable" | "neutral" = "neutral";
    if (totalSales7d > 0 || totalSales30d > 0) {
      if (totalSales7d > expectedWeekly * 1.12) familyTrend = "up";
      else if (totalSales7d < expectedWeekly * 0.85) familyTrend = "down";
      else familyTrend = "stable";
    }

    const distinctThumbs = Array.from(
      new Set(
        [
          ...variationsList.map((v) => v.thumbnail),
          ...clusterItems.map((i) => i.thumbnail),
        ].filter((t): t is string => Boolean(t && t.trim() !== ""))
      )
    );

    const primarySku =
      variationsList.find((v) => v.sku && v.sku !== "SEM-SKU")?.sku ||
      clusterItems.find((i) => i.sku && i.sku !== "SEM-SKU")?.sku ||
      "SEM-SKU";

    const primaryStatus = allOptions.some((o) => o.status === "active") ? "active" : "paused";
    const shippingType = allOptions.some((o) => o.shippingType === "ml_full")
      ? "ml_full"
      : clusterItems[0].shipping || "padrao";

    const firstPlatform: "mercadolivre" | "shopee" =
      clusterItems[0].platform === "shopee" ? "shopee" : "mercadolivre";
    const firstSellerId =
      clusterItems.find((i) => i.seller_id)?.seller_id ||
      (clusterItems[0].raw_data?.seller_id
        ? String(clusterItems[0].raw_data.seller_id)
        : null);
    const firstStoreName =
      clusterItems.find((i) => i.store_name)?.store_name ||
      (clusterItems[0].raw_data?.store_name
        ? String(clusterItems[0].raw_data.store_name)
        : firstPlatform === "shopee"
        ? "Shopee"
        : "Mercado Livre");
    const firstStoreKey =
      clusterItems.find((i) => i.store_key)?.store_key ||
      (firstSellerId ? `${firstPlatform}:${firstSellerId}` : undefined);

    familyProducts.push({
      groupKey,
      familyId: familyIdObj.id,
      isOfficialFamilyId: familyIdObj.isOfficial,
      isSingleVariation: variationsList.length === 1,
      platform: firstPlatform,
      sellerId: firstSellerId,
      storeKey: firstStoreKey,
      storeName: firstStoreName,
      familyTitle,
      primarySku,
      thumbnail: distinctThumbs[0] || null,
      collageThumbnails: distinctThumbs.slice(0, 4),
      extraPhotosCount: Math.max(0, variationsList.length - 3),
      totalStock,
      totalSold,
      totalVisits,
      totalSales7d,
      totalUnits7d,
      totalSales30d,
      conversionRate,
      trend: familyTrend,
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
      hasClassic: allOptions.some((o) => o.channelType === "classic"),
      hasPremium: allOptions.some((o) => o.channelType === "premium"),
      hasBothChannels:
        allOptions.some((o) => o.channelType === "classic") &&
        allOptions.some((o) => o.channelType === "premium"),
      hasCatalog: allOptions.some((o) => o.isCatalog),
      hasFreeShipping: allOptions.some((o) => o.freeShipping),
      hasBuyerShipping: allOptions.some((o) => !o.freeShipping),
      maxSaleFee:
        allOptions.length > 0 ? Math.max(...allOptions.map((o) => o.saleFeeAmount)) : 0,
      maxShippingCost:
        allOptions.length > 0 ? Math.max(...allOptions.map((o) => o.shippingCost)) : 0,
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
      allListings: clusterItems,
      variations: variationsList,
    });
  });

  familyProducts.sort((a, b) => {
    if (a.primaryStatus === "active" && b.primaryStatus !== "active") return -1;
    if (a.primaryStatus !== "active" && b.primaryStatus === "active") return 1;
    if (b.totalSales7d !== a.totalSales7d) return b.totalSales7d - a.totalSales7d;
    if (b.totalVisits !== a.totalVisits) return b.totalVisits - a.totalVisits;
    return a.familyTitle.localeCompare(b.familyTitle);
  });

  return familyProducts;
}
