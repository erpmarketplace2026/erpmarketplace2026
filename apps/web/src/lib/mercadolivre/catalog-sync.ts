import type {
  MlCatalogItemStatus,
  MlFamilyUpsertInput,
  MlSaleOptionUpsertInput,
  MlVariationMlbRef,
  MlVariationUpsertInput,
} from "@/types/ml-catalog";

const ML_API_BASE = "https://api.mercadolibre.com";
const MULTIGET_CHUNK_SIZE = 20;
const DEFAULT_CONCURRENCY = 10;
const VISITS_CONCURRENCY = 12;

const VARIATION_ATTRIBUTE_IDS = new Set([
  "COLOR",
  "MAIN_COLOR",
  "SECONDARY_COLOR",
  "FRAGRANCE",
  "SCENT",
  "AROMA",
  "FLAVOR",
  "VEHICLE_MODEL",
  "COMPATIBLE_VEHICLE",
  "CAR_MODEL",
  "FINISH",
  "SURFACE_FINISH",
  "FABRIC_DESIGN",
  "PATTERN",
  "SIZE",
  "VOLTAGE",
  "CAPACITY",
  "VOLUME_CAPACITY",
  "SIDE",
  "POSITION",
]);

export interface MlItemRaw {
  id: string;
  title: string;
  category_id?: string;
  domain_id?: string;
  price?: number;
  base_price?: number;
  original_price?: number | null;
  available_quantity?: number;
  sold_quantity?: number;
  listing_type_id?: string;
  condition?: string;
  status?: string;
  sub_status?: string[];
  tags?: string[];
  deal_ids?: string[];
  permalink?: string;
  thumbnail?: string;
  pictures?: Array<{ id?: string; url?: string; secure_url?: string }>;
  shipping?: {
    free_shipping?: boolean;
    logistic_type?: string;
    mode?: string;
    tags?: string[];
  };
  family_id?: string | number | null;
  family_name?: string | null;
  user_product_id?: string | null;
  parent_item_id?: string | null;
  catalog_product_id?: string | null;
  catalog_listing?: boolean;
  health?: number | null;
  seller_custom_field?: string | null;
  attributes?: Array<{ id?: string; value_name?: string | null }>;
  variation_attributes?: Array<{ id?: string; value_name?: string | null }>;
  sale_terms?: Array<{ id?: string; value_name?: string | null }>;
  variations?: Array<{
    id?: string | number;
    price?: number;
    original_price?: number | null;
    available_quantity?: number;
    sold_quantity?: number;
    seller_custom_field?: string | null;
    user_product_id?: string | null;
    picture_ids?: string[];
    attributes?: Array<{ id?: string; value_name?: string | null }>;
    attribute_combinations?: Array<{ id?: string; value_name?: string | null }>;
  }>;
}

export interface EnrichedMlItemData {
  item: MlItemRaw;
  basePrice: number;
  promoPrice: number | null;
  activePrice: number;
  hasWholesale: boolean;
  saleFeeAmount: number;
  saleFeePct: number;
  shippingCostAmount: number;
  freeShipping: boolean;
  shippingModeLabel: string;
  shippingLogisticType: string;
  netReceiveAmount: number;
  visits7d: number;
  sales7d: number;
  sales30d: number;
  units7d?: number;
  units30d?: number;
  conversionRate7d: number;
  healthScore: number | null;
  pendingGoalsCount: number;
  recommendationTitle: string | null;
  recommendationAction: string | null;
  recommendationButton?: string | null;
  missingVideo?: boolean;
  experienceStatus?: string | null;
  experienceColor?: string | null;
  experienceScore?: number | null;
}

export interface NormalizedMlCatalogBatch {
  families: MlFamilyUpsertInput[];
  variations: MlVariationUpsertInput[];
  saleOptions: MlSaleOptionUpsertInput[];
}

export interface SerializedOrderMetrics {
  sales7d: Record<string, number>;
  sales30d: Record<string, number>;
  units7d: Record<string, number>;
  units30d: Record<string, number>;
}

export interface PaidOrdersMetricsMaps {
  sales7d: Map<string, number>;
  sales30d: Map<string, number>;
  units7d: Map<string, number>;
  units30d: Map<string, number>;
}

export function serializeOrderMetrics(m: PaidOrdersMetricsMaps): SerializedOrderMetrics {
  return {
    sales7d: Object.fromEntries(m.sales7d),
    sales30d: Object.fromEntries(m.sales30d),
    units7d: Object.fromEntries(m.units7d),
    units30d: Object.fromEntries(m.units30d),
  };
}

export function deserializeOrderMetrics(raw?: SerializedOrderMetrics | null): PaidOrdersMetricsMaps {
  return {
    sales7d: new Map(
      Object.entries(raw?.sales7d ?? {}).map(([k, v]) => [k, Number(v || 0)])
    ),
    sales30d: new Map(
      Object.entries(raw?.sales30d ?? {}).map(([k, v]) => [k, Number(v || 0)])
    ),
    units7d: new Map(
      Object.entries(raw?.units7d ?? {}).map(([k, v]) => [k, Number(v || 0)])
    ),
    units30d: new Map(
      Object.entries(raw?.units30d ?? {}).map(([k, v]) => [k, Number(v || 0)])
    ),
  };
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatMlbDigits(itemId: string): string {
  return itemId.replace(/^MLB-?/i, "").trim() || itemId;
}

export function isPremiumListingType(listingTypeId?: string | null): boolean {
  const normalized = String(listingTypeId || "").toLowerCase();
  return normalized.includes("gold_pro") || normalized === "premium";
}

export function getChannelLabel(listingTypeId?: string | null): "Clássico" | "Premium" {
  return isPremiumListingType(listingTypeId) ? "Premium" : "Clássico";
}

export function mapLogisticType(logisticType?: string | null): string {
  if (logisticType === "fulfillment") return "ml_full";
  if (logisticType === "self_service") return "ml_flex";
  if (logisticType === "cross_docking" || logisticType === "xd_drop_off") return "ml_coleta";
  return "padrao";
}

export function normalizeItemStatus(status?: string | null): MlCatalogItemStatus {
  const s = String(status || "").toLowerCase().trim();
  if (s === "active") return "active";
  if (s === "under_review") return "under_review";
  if (s === "paused") return "paused";
  if (s === "inactive") return "inactive";
  if (s === "not_yet_active") return "not_yet_active";
  if (s === "payment_required") return "payment_required";
  if (s === "closed") return "closed";
  return "paused";
}

export function detectHasWholesale(item: MlItemRaw): boolean {
  if (
    Array.isArray(item.tags) &&
    item.tags.some((t) => {
      const norm = String(t || "").toLowerCase();
      return (
        norm === "standard_price_by_quantity" ||
        norm.includes("wholesale") ||
        norm.includes("price_by_quantity")
      );
    })
  ) {
    return true;
  }

  if (
    Array.isArray(item.sale_terms) &&
    item.sale_terms.some((t) => String(t.id || "").toUpperCase().includes("WHOLESALE"))
  ) {
    return true;
  }

  return false;
}

export function extractItemSku(item: MlItemRaw): string | null {
  const skuAttr = item.attributes?.find(
    (a) => a.id === "SELLER_SKU" || a.id === "SKU"
  );
  const firstVarSkuAttr = item.variations?.[0]?.attributes?.find(
    (a) => a.id === "SELLER_SKU" || a.id === "SKU"
  );
  const candidate =
    skuAttr?.value_name ||
    item.seller_custom_field ||
    firstVarSkuAttr?.value_name ||
    item.variations?.[0]?.seller_custom_field ||
    null;

  return candidate && candidate.trim() !== "" ? candidate.trim() : null;
}

export function extractVariationName(item: MlItemRaw): string {
  // 1. User Products: título = [family_name] + " " + [Nome da Variação]
  if (item.family_name && item.title) {
    const famClean = item.family_name.trim();
    const titleClean = item.title.trim();
    if (
      titleClean.toLowerCase().startsWith(famClean.toLowerCase()) &&
      titleClean.length > famClean.length + 1
    ) {
      const suffix = titleClean
        .slice(famClean.length)
        .replace(/^[\s\-|:/]+/, "")
        .trim();
      if (suffix.length >= 2) {
        return suffix;
      }
    }
  }

  // 2. variation_attributes explícito do item
  if (Array.isArray(item.variation_attributes) && item.variation_attributes.length > 0) {
    const parts = item.variation_attributes
      .map((a) => a.value_name?.trim())
      .filter((v): v is string => Boolean(v));
    if (parts.length > 0) return parts.join(" | ");
  }

  // 3. attribute_combinations da primeira variação (itens legados de 1 variação)
  if (
    Array.isArray(item.variations) &&
    item.variations.length === 1 &&
    Array.isArray(item.variations[0].attribute_combinations)
  ) {
    const parts = item.variations[0].attribute_combinations
      .map((c) => c.value_name?.trim())
      .filter((v): v is string => Boolean(v));
    if (parts.length > 0) return parts.join(" | ");
  }

  // 4. Atributos físicos relevantes
  if (Array.isArray(item.attributes)) {
    const values: string[] = [];
    for (const attr of item.attributes) {
      const id = String(attr.id || "").toUpperCase();
      const val = attr.value_name?.trim();
      if (
        VARIATION_ATTRIBUTE_IDS.has(id) &&
        val &&
        val.length <= 40 &&
        !val.includes(",") &&
        !values.includes(val)
      ) {
        values.push(val);
      }
    }
    if (values.length > 0) return values.join(" | ");
  }

  return item.title;
}

/**
 * Ordenação determinística das Opções de Venda (Nível 3) dentro de uma Variação (Nível 2):
 * Ativos primeiro → Clássico antes de Premium → Loja antes de Catálogo → Menor preço → MLB.
 */
export function sortSaleOptions(options: MlSaleOptionUpsertInput[]): MlSaleOptionUpsertInput[] {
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

    const aPrice = a.promo_price ?? a.base_price;
    const bPrice = b.promo_price ?? b.base_price;
    if (aPrice !== bPrice) return aPrice - bPrice;

    return a.item_id.localeCompare(b.item_id);
  });
}

/**
 * Normaliza a lista de itens enriquecidos da API do ML na hierarquia estrita de 3 níveis:
 * Nível 1 (`ml_families`) → Nível 2 (`ml_variations`) → Nível 3 (`ml_sale_options`).
 */
export function normalizeCatalogHierarchy(
  enrichedItems: EnrichedMlItemData[]
): NormalizedMlCatalogBatch {
  const familyBuckets = new Map<
    string,
    {
      isOfficial: boolean;
      title: string;
      thumbnailUrl: string | null;
      items: EnrichedMlItemData[];
    }
  >();

  for (const entry of enrichedItems) {
    const { item } = entry;
    const rawFamilyId =
      item.family_id !== null &&
      item.family_id !== undefined &&
      String(item.family_id).trim() !== ""
        ? String(item.family_id).trim()
        : null;
    const familyId = rawFamilyId || `LEGACY_${item.id}`;
    const isOfficial = Boolean(rawFamilyId);
    const primaryThumb =
      item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || null;

    const existing = familyBuckets.get(familyId);
    if (!existing) {
      familyBuckets.set(familyId, {
        isOfficial,
        title: (item.family_name && item.family_name.trim()) || item.title,
        thumbnailUrl: primaryThumb,
        items: [entry],
      });
    } else {
      if (!existing.thumbnailUrl && primaryThumb) {
        existing.thumbnailUrl = primaryThumb;
      }
      if (
        item.family_name &&
        item.family_name.trim() &&
        existing.title === existing.items[0]?.item.title
      ) {
        existing.title = item.family_name.trim();
      }
      existing.items.push(entry);
    }
  }

  const families: MlFamilyUpsertInput[] = [];
  const variations: MlVariationUpsertInput[] = [];
  const saleOptions: MlSaleOptionUpsertInput[] = [];

  for (const [familyId, bucket] of Array.from(familyBuckets.entries())) {
    const variationBuckets = new Map<
      string,
      {
        variationName: string;
        sku: string | null;
        thumbnailUrl: string | null;
        availableQuantity: number;
        hasActiveStockAssigned: boolean;
        options: MlSaleOptionUpsertInput[];
      }
    >();

    for (const entry of bucket.items) {
      const { item } = entry;
      const rawUpId =
        item.user_product_id?.trim() ||
        item.variations?.[0]?.user_product_id?.trim() ||
        null;
      const userProductId = rawUpId || `LEGACY_UP_${item.id}`;
      const sku = extractItemSku(item);
      const varName = extractVariationName(item);
      const thumb =
        item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || null;
      const status = normalizeItemStatus(item.status);
      const permalink =
        item.permalink ||
        `https://produto.mercadolivre.com.br/${item.id.replace(/^MLB(\d+)/i, "MLB-$1")}`;
      const subStatus =
        Array.isArray(item.sub_status) && item.sub_status.length > 0
          ? item.sub_status.join(",")
          : null;

      const units7d = entry.units7d ?? entry.sales7d;
      const units30d = entry.units30d ?? entry.sales30d;

      const optionRow: MlSaleOptionUpsertInput = {
        item_id: item.id,
        user_product_id: userProductId,
        family_id: familyId,
        title: item.title,
        category_id: item.category_id || null,
        listing_type_id: item.listing_type_id || "gold_special",
        catalog_listing: Boolean(item.catalog_listing),
        catalog_product_id: item.catalog_product_id ? String(item.catalog_product_id) : null,
        has_wholesale: entry.hasWholesale,
        base_price: entry.basePrice,
        promo_price: entry.promoPrice,
        sale_fee_amount: entry.saleFeeAmount,
        sale_fee_pct: entry.saleFeePct,
        shipping_cost_amount: entry.shippingCostAmount,
        free_shipping: entry.freeShipping,
        shipping_mode_label: entry.shippingModeLabel,
        shipping_logistic_type: entry.shippingLogisticType,
        net_receive_amount: entry.netReceiveAmount,
        visits_7d: entry.visits7d,
        sales_7d: entry.sales7d,
        sales_30d: entry.sales30d,
        units_7d: units7d,
        units_30d: units30d,
        sold_quantity: Math.max(0, Number(item.sold_quantity || 0)),
        conversion_rate_7d: entry.conversionRate7d,
        health_score: entry.healthScore,
        pending_goals_count: entry.pendingGoalsCount,
        recommendation_title: entry.recommendationTitle,
        recommendation_action: entry.recommendationAction,
        recommendation_button: entry.recommendationButton ?? null,
        missing_video: Boolean(entry.missingVideo),
        experience_status: entry.experienceStatus ?? null,
        experience_color: entry.experienceColor ?? null,
        experience_score: entry.experienceScore ?? null,
        status,
        sub_status: subStatus,
        permalink,
        thumbnail_url: thumb,
      };

      const itemStock = Math.max(0, Number(item.available_quantity || 0));
      const isOptionActive = status === "active";
      const existingVar = variationBuckets.get(userProductId);

      if (!existingVar) {
        variationBuckets.set(userProductId, {
          variationName: varName,
          sku,
          thumbnailUrl: thumb,
          availableQuantity: itemStock,
          hasActiveStockAssigned: isOptionActive,
          options: [optionRow],
        });
      } else {
        if (!existingVar.sku && sku) existingVar.sku = sku;
        if (!existingVar.thumbnailUrl && thumb) existingVar.thumbnailUrl = thumb;
        if (existingVar.variationName === bucket.title && varName !== bucket.title) {
          existingVar.variationName = varName;
        }
        // Estoque unificado do User Product: prioriza o estoque das opções ativas (nunca soma Clássico + Premium)
        if (isOptionActive && !existingVar.hasActiveStockAssigned) {
          existingVar.availableQuantity = itemStock;
          existingVar.hasActiveStockAssigned = true;
        } else if (isOptionActive === existingVar.hasActiveStockAssigned) {
          existingVar.availableQuantity = Math.max(existingVar.availableQuantity, itemStock);
        }
        existingVar.options.push(optionRow);
      }
    }

    let familyHasActiveOption = false;
    let familyHasUnderReview = false;

    for (const [userProductId, vBucket] of Array.from(variationBuckets.entries())) {
      const sortedOpts = sortSaleOptions(vBucket.options);
      if (sortedOpts.some((o) => o.status === "active")) {
        familyHasActiveOption = true;
      }
      if (sortedOpts.some((o) => o.status === "under_review")) {
        familyHasUnderReview = true;
      }

      const mlbsList: MlVariationMlbRef[] = sortedOpts.map((o) => ({
        item_id: o.item_id,
        clean_digits: formatMlbDigits(o.item_id),
        permalink: o.permalink,
        listing_type_id: o.listing_type_id,
        channel_label: getChannelLabel(o.listing_type_id),
        catalog_listing: o.catalog_listing,
        status: o.status,
        units_7d: o.units_7d,
        units_30d: o.units_30d,
        missing_video: o.missing_video,
        experience_status: o.experience_status,
        experience_color: o.experience_color,
        experience_score: o.experience_score,
        recommendation_title: o.recommendation_title,
        recommendation_action: o.recommendation_action,
        recommendation_button: o.recommendation_button,
      }));

      variations.push({
        user_product_id: userProductId,
        family_id: familyId,
        variation_name: vBucket.variationName,
        sku: vBucket.sku,
        thumbnail_url: vBucket.thumbnailUrl,
        available_quantity: vBucket.availableQuantity,
        mlbs_list: mlbsList,
      });

      saleOptions.push(...sortedOpts);
    }

    families.push({
      family_id: familyId,
      is_official_family_id: bucket.isOfficial,
      title: bucket.title,
      thumbnail_url: bucket.thumbnailUrl,
      status: familyHasActiveOption
        ? "active"
        : familyHasUnderReview
        ? "under_review"
        : "paused",
    });
  }

  return { families, variations, saleOptions };
}

// ==============================================================================
// CLIENTE HTTP RESILIENTE PARA A API DO MERCADO LIVRE (RETRY + RATE LIMIT 429)
// ==============================================================================

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchMlWithRetry(
  url: string,
  accessToken: string,
  maxRetries = 3,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  let attempt = 0;
  let lastRes: Response | null = null;

  while (attempt <= maxRetries) {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        ...extraHeaders,
      },
      cache: "no-store",
    });

    if (res.ok || (res.status !== 429 && res.status < 500)) {
      return res;
    }

    lastRes = res;
    attempt++;
    if (attempt > maxRetries) break;

    const retryAfterSec = Number(res.headers.get("retry-after"));
    const backoffMs =
      Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(retryAfterSec * 1000, 4000)
        : 350 * Math.pow(2, attempt - 1);
    await sleep(backoffMs);
  }

  return lastRes as Response;
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (nextIdx < items.length) {
      const currentIdx = nextIdx++;
      results[currentIdx] = await worker(items[currentIdx]);
    }
  }

  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: poolSize }, () => runWorker()));
  return results;
}

/**
 * Varre 100% dos anúncios do vendedor na API do Mercado Livre usando `search_type=scan`
 * SEM filtro restritivo de status inicial (captura ativos, pausados, em revisão, inativos e para corrigir),
 * com varredura complementar por status caso o `paging.total` indique qualquer item remanescente.
 */
export async function fetchAllSellerItemIds(
  sellerId: string | number,
  accessToken: string,
  maxFetch = 15000
): Promise<{ itemIds: string[]; authFailedStatus?: number }> {
  const uniqueIds = new Set<string>();
  let expectedTotal = 0;

  // 1. Varredura global `search_type=scan` sem filtro de status (rápida e completa: ~100 itens por página)
  let globalScrollId: string | null = null;
  let scanPages = 0;
  while (uniqueIds.size < maxFetch && scanPages < 250) {
    let url = `${ML_API_BASE}/users/${encodeURIComponent(
      String(sellerId)
    )}/items/search?search_type=scan&limit=100`;
    if (globalScrollId) {
      url += `&scroll_id=${encodeURIComponent(globalScrollId)}`;
    }

    const res = await fetchMlWithRetry(url, accessToken);
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return { itemIds: Array.from(uniqueIds), authFailedStatus: res.status };
      }
      break;
    }

    const data = await res.json().catch(() => null);
    if (!data) break;
    if (Number(data?.paging?.total || 0) > expectedTotal) {
      expectedTotal = Number(data.paging.total);
    }

    const results: string[] = Array.isArray(data.results) ? data.results : [];
    scanPages++;
    if (results.length === 0) break;

    for (const id of results) {
      if (id && typeof id === "string") {
        uniqueIds.add(id.trim().toUpperCase());
      }
    }

    globalScrollId = data.scroll_id || null;
    if (!globalScrollId) break;
  }

  // 2. Garantia complementar por status caso o scan global não tenha alcançado `expectedTotal`
  if (uniqueIds.size === 0 || (expectedTotal > 0 && uniqueIds.size < expectedTotal)) {
    const statusesToSweep = [
      "active",
      "paused",
      "under_review",
      "inactive",
      "not_yet_active",
      "payment_required",
    ];

    for (const status of statusesToSweep) {
      let scrollId: string | null = null;
      let offset = 0;
      let useScan = true;

      while (uniqueIds.size < maxFetch) {
        const searchUrl = useScan
          ? `${ML_API_BASE}/users/${encodeURIComponent(
              String(sellerId)
            )}/items/search?search_type=scan&status=${status}&limit=100${
              scrollId ? `&scroll_id=${encodeURIComponent(scrollId)}` : ""
            }`
          : `${ML_API_BASE}/users/${encodeURIComponent(
              String(sellerId)
            )}/items/search?status=${status}&limit=50&offset=${offset}`;

        const searchRes = await fetchMlWithRetry(searchUrl, accessToken);
        if (!searchRes.ok) {
          if (searchRes.status === 401 || searchRes.status === 403) {
            return { itemIds: Array.from(uniqueIds), authFailedStatus: searchRes.status };
          }
          if (useScan && !scrollId) {
            useScan = false;
            continue;
          }
          break;
        }

        const searchData = await searchRes.json().catch(() => null);
        const results: string[] = Array.isArray(searchData?.results)
          ? searchData.results
          : [];
        if (results.length === 0) break;

        for (const id of results) {
          if (id && typeof id === "string") {
            uniqueIds.add(id.trim().toUpperCase());
          }
        }

        if (useScan) {
          scrollId = searchData?.scroll_id || null;
          if (!scrollId) break;
        } else {
          const total = Number(searchData?.paging?.total || 0);
          offset += 50;
          if (offset >= total || offset >= 1000 || results.length < 50) break;
        }
      }
    }
  }

  return { itemIds: Array.from(uniqueIds) };
}

async function fetchSingleItemSafe(
  itemId: string,
  accessToken: string,
  querySuffix = "include_attributes=all"
): Promise<{ kind: "ok"; body: MlItemRaw } | { kind: "closed" } | { kind: "failed" }> {
  const url = `${ML_API_BASE}/items/${encodeURIComponent(itemId)}${
    querySuffix ? `?${querySuffix}` : ""
  }`;
  const res = await fetchMlWithRetry(url, accessToken, 3).catch(() => null);
  if (!res) return { kind: "failed" };
  if (res.status === 404) return { kind: "closed" };
  if (!res.ok) return { kind: "failed" };

  const body = (await res.json().catch(() => null)) as MlItemRaw | null;
  if (!body || !body.id) return { kind: "failed" };
  if (String(body.status || "").toLowerCase() === "closed") {
    return { kind: "closed" };
  }
  return { kind: "ok", body };
}

/**
 * Descobre 100% dos anúncios da conta (excluindo apenas `closed`) e os agrupa em lotes
 * alinhados estritamente por `family_id`, com fallback automático para `GET /items/{id}`
 * caso o Mercado Livre bloqueie rajadas de Multiget (`/items?ids=`) com HTTP 403 ResourceDeprecated.
 */
export async function discoverSellerFamilyBatches(
  sellerId: string | number,
  accessToken: string,
  targetBatchSize = 90
): Promise<{
  totalItems: number;
  allScannedItemIds: string[];
  allValidItemIds: string[];
  batches: string[][];
  authFailedStatus?: number;
}> {
  const { itemIds, authFailedStatus } = await fetchAllSellerItemIds(sellerId, accessToken);
  if (authFailedStatus && itemIds.length === 0) {
    return {
      totalItems: 0,
      allScannedItemIds: [],
      allValidItemIds: [],
      batches: [],
      authFailedStatus,
    };
  }
  if (itemIds.length === 0) {
    return { totalItems: 0, allScannedItemIds: [], allValidItemIds: [], batches: [] };
  }

  const chunks: string[][] = [];
  for (let i = 0; i < itemIds.length; i += MULTIGET_CHUNK_SIZE) {
    chunks.push(itemIds.slice(i, i + MULTIGET_CHUNK_SIZE));
  }

  const metaChunks = await runWithConcurrency(chunks, 3, async (chunk) => {
    const parsed: Array<{ id: string; familyKey: string; status: string }> = [];
    const missingForFallback: string[] = [];

    const url = `${ML_API_BASE}/items?ids=${chunk.join(",")}&attributes=id,family_id,status`;
    const res = await fetchMlWithRetry(url, accessToken, 2).catch(() => null);
    const data = res && res.ok ? await res.json().catch(() => null) : null;

    if (Array.isArray(data)) {
      const seenInChunk = new Set<string>();
      for (const entry of data) {
        const b = entry?.body;
        const code = Number(entry?.code ?? 0);
        if (b?.id) {
          seenInChunk.add(String(b.id).toUpperCase());
        }
        if (code === 404) continue;
        if (code !== 200 || !b?.id) continue;

        const st = String(b.status || "active").toLowerCase();
        if (st === "closed") continue;
        const fam =
          b.family_id !== null &&
          b.family_id !== undefined &&
          String(b.family_id).trim() !== ""
            ? String(b.family_id).trim()
            : `LEGACY_${b.id}`;
        parsed.push({ id: String(b.id).toUpperCase(), familyKey: fam, status: st });
      }

      for (const rawId of chunk) {
        const normId = rawId.toUpperCase();
        if (!seenInChunk.has(normId)) {
          missingForFallback.push(normId);
        }
      }
    } else {
      missingForFallback.push(...chunk.map((c) => c.toUpperCase()));
    }

    if (missingForFallback.length > 0) {
      const singleResults = await runWithConcurrency(
        missingForFallback,
        8,
        async (singleId) => {
          const single = await fetchSingleItemSafe(
            singleId,
            accessToken,
            "attributes=id,family_id,status"
          );
          if (single.kind === "closed") return null;
          if (single.kind === "ok") {
            const b = single.body;
            const fam =
              b.family_id !== null &&
              b.family_id !== undefined &&
              String(b.family_id).trim() !== ""
                ? String(b.family_id).trim()
                : `LEGACY_${b.id}`;
            return {
              id: String(b.id).toUpperCase(),
              familyKey: fam,
              status: String(b.status || "active").toLowerCase(),
            };
          }
          // Se falhou transitoriamente, mantém no plano para tentar novamente na etapa do lote
          return {
            id: singleId,
            familyKey: `LEGACY_${singleId}`,
            status: "active",
          };
        }
      );

      for (const sr of singleResults) {
        if (sr) parsed.push(sr);
      }
    }

    return parsed;
  });

  const flatMeta = metaChunks.flat();
  const byFamily = new Map<string, string[]>();
  for (const m of flatMeta) {
    const list = byFamily.get(m.familyKey) || [];
    if (!list.includes(m.id)) list.push(m.id);
    byFamily.set(m.familyKey, list);
  }

  const batches: string[][] = [];
  let currentBatch: string[] = [];

  for (const famItems of Array.from(byFamily.values())) {
    if (currentBatch.length > 0 && currentBatch.length + famItems.length > targetBatchSize) {
      batches.push(currentBatch);
      currentBatch = [...famItems];
    } else {
      currentBatch.push(...famItems);
    }
  }
  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  const allValidItemIds = flatMeta.map((m) => m.id);
  return {
    totalItems: allValidItemIds.length,
    allScannedItemIds: itemIds,
    allValidItemIds,
    batches,
  };
}

export async function fetchItemsMultigetDetailed(
  itemIds: string[],
  accessToken: string
): Promise<{
  items: MlItemRaw[];
  closedIds: string[];
  failedIds: string[];
}> {
  const chunks: string[][] = [];
  for (let i = 0; i < itemIds.length; i += MULTIGET_CHUNK_SIZE) {
    chunks.push(itemIds.slice(i, i + MULTIGET_CHUNK_SIZE));
  }

  const items: MlItemRaw[] = [];
  const closedIds: string[] = [];
  const failedIds: string[] = [];

  await runWithConcurrency(chunks, 3, async (chunk) => {
    const needSingleFallback: string[] = [];
    const url = `${ML_API_BASE}/items?ids=${chunk.join(",")}&include_attributes=all`;
    const res = await fetchMlWithRetry(url, accessToken, 2).catch(() => null);
    const data = res && res.ok ? await res.json().catch(() => null) : null;

    if (Array.isArray(data)) {
      const handledInChunk = new Set<string>();
      for (const w of data as Array<{ code?: number; body?: MlItemRaw }>) {
        const idUpper = w?.body?.id ? String(w.body.id).toUpperCase() : "";
        if (w?.code === 200 && w.body?.id) {
          handledInChunk.add(idUpper);
          if (String(w.body.status || "").toLowerCase() === "closed") {
            closedIds.push(idUpper);
          } else {
            items.push(w.body);
          }
        } else if (w?.code === 404 && idUpper) {
          handledInChunk.add(idUpper);
          closedIds.push(idUpper);
        }
      }

      for (const reqId of chunk) {
        const norm = reqId.toUpperCase();
        if (!handledInChunk.has(norm)) {
          needSingleFallback.push(norm);
        }
      }
    } else {
      needSingleFallback.push(...chunk.map((c) => c.toUpperCase()));
    }

    if (needSingleFallback.length > 0) {
      await runWithConcurrency(needSingleFallback, 8, async (singleId) => {
        const single = await fetchSingleItemSafe(
          singleId,
          accessToken,
          "include_attributes=all"
        );
        if (single.kind === "ok") {
          items.push(single.body);
        } else if (single.kind === "closed") {
          closedIds.push(singleId);
        } else {
          failedIds.push(singleId);
        }
      });
    }
  });

  return { items, closedIds, failedIds };
}

export async function fetchItemsMultiget(
  itemIds: string[],
  accessToken: string
): Promise<MlItemRaw[]> {
  const detailed = await fetchItemsMultigetDetailed(itemIds, accessToken);
  return detailed.items;
}

/**
 * Busca visitas reais dos últimos 7 dias por MLB via `/items/{ITEM_ID}/visits/time_window?last=7&unit=day`.
 * IMPORTANTE: A API do Mercado Livre rejeita múltiplos IDs (`maximum amount of items to query is 1`),
 * exigindo consulta individual por `item_id` com pool concorrente controlado.
 */
export async function fetchVisits7dByItem(
  itemIds: string[],
  accessToken: string
): Promise<Map<string, number>> {
  const visitsMap = new Map<string, number>();

  await runWithConcurrency(itemIds, VISITS_CONCURRENCY, async (itemId) => {
    const url = `${ML_API_BASE}/items/${encodeURIComponent(
      itemId
    )}/visits/time_window?last=7&unit=day`;
    const res = await fetchMlWithRetry(url, accessToken, 2).catch(() => null);
    if (!res || !res.ok) return;

    const payload = await res.json().catch(() => null);
    const total = Number(payload?.total_visits ?? 0);
    if (Number.isFinite(total)) {
      visitsMap.set(itemId, Math.max(0, Math.round(total)));
    }
  });

  return visitsMap;
}

/**
 * Busca pedidos pagos reais dos últimos 30 dias (e separa últimos 7 dias) via `/orders/search`.
 * Alinha `sales7d` exatamente com a coluna "Métricas últ. 7 dias" do Mercado Livre:
 * - `sales7d` = quantidade de vendas/pedidos pagos distintos contendo o MLB (ex: 10 vendas → 2,4% conversão)
 * - `units7d` = soma total de unidades vendidas do MLB no período (ex: 19 unidades)
 */
export async function fetchPaidOrdersMetricsByItem(
  sellerId: string | number,
  accessToken: string
): Promise<PaidOrdersMetricsMaps> {
  const sales7d = new Map<string, number>();
  const sales30d = new Map<string, number>();
  const units7d = new Map<string, number>();
  const units30d = new Map<string, number>();

  const now = new Date();
  const todayMidnightUtcMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0,
    0,
    0,
    0
  );
  // Alinhado exatamente ao `date_from` (00:00:00Z de 7 dias atrás) retornado por `/visits/time_window?last=7&unit=day`
  const from30dIso = new Date(todayMidnightUtcMs - 30 * 24 * 60 * 60 * 1000).toISOString();
  const cutoff7dMs = todayMidnightUtcMs - 7 * 24 * 60 * 60 * 1000;

  let offset = 0;
  const limit = 50;
  const maxOffset = 10000;

  while (offset < maxOffset) {
    const url = `${ML_API_BASE}/orders/search?seller=${encodeURIComponent(
      String(sellerId)
    )}&order.status=paid&order.date_created.from=${encodeURIComponent(
      from30dIso
    )}&sort=date_desc&limit=${limit}&offset=${offset}`;

    const res = await fetchMlWithRetry(url, accessToken);
    if (!res.ok) break;

    const data = await res.json().catch(() => null);
    const results: Array<{
      id?: number | string;
      date_created?: string;
      status?: string;
      order_items?: Array<{ item?: { id?: string }; quantity?: number }>;
    }> = Array.isArray(data?.results) ? data.results : [];

    if (results.length === 0) break;

    for (const order of results) {
      if (order.status && order.status !== "paid") continue;
      const orderTimeMs = order.date_created ? Date.parse(order.date_created) : 0;
      const isLast7d = orderTimeMs >= cutoff7dMs;
      const seenMlbsInThisOrder = new Set<string>();

      for (const orderItem of order.order_items || []) {
        const mlbId = orderItem.item?.id?.trim().toUpperCase();
        const qty = Math.max(0, Number(orderItem.quantity || 0));
        if (!mlbId || qty <= 0) continue;

        units30d.set(mlbId, (units30d.get(mlbId) || 0) + qty);
        if (isLast7d) {
          units7d.set(mlbId, (units7d.get(mlbId) || 0) + qty);
        }

        if (!seenMlbsInThisOrder.has(mlbId)) {
          seenMlbsInThisOrder.add(mlbId);
          sales30d.set(mlbId, (sales30d.get(mlbId) || 0) + 1);
          if (isLast7d) {
            sales7d.set(mlbId, (sales7d.get(mlbId) || 0) + 1);
          }
        }
      }
    }

    const total = Number(data?.paging?.total || 0);
    offset += results.length;
    if (offset >= total || results.length < limit) break;
  }

  return { sales7d, sales30d, units7d, units30d };
}

/**
 * Busca preço cheio (`regular_amount`) e preço ativo/promocional (`amount`) exatos
 * via `GET /items/{ITEM_ID}/sale_price?context=channel_marketplace` para itens ativos,
 * e detecta preços de atacado diretamente via tag oficial `standard_price_by_quantity`.
 */
async function fetchSalePriceExact(
  item: MlItemRaw,
  accessToken: string
): Promise<{
  basePrice: number;
  promoPrice: number | null;
  activePrice: number;
  hasWholesale: boolean;
}> {
  const fallbackBase = Number(item.original_price || item.base_price || item.price || 0);
  const fallbackPrice = Number(item.price || 0);

  let basePrice = fallbackBase > 0 ? fallbackBase : fallbackPrice;
  let promoPrice: number | null =
    item.original_price && Number(item.original_price) > fallbackPrice && fallbackPrice > 0
      ? fallbackPrice
      : null;

  let hasWholesale = detectHasWholesale(item);

  // Apenas itens ativos precisam consultar campanha promocional vigente em tempo real
  if (String(item.status || "").toLowerCase() === "active") {
    try {
      const url = `${ML_API_BASE}/items/${encodeURIComponent(
        item.id
      )}/sale_price?context=channel_marketplace`;
      const res = await fetchMlWithRetry(url, accessToken, 2);

      if (res.ok) {
        const data = await res.json().catch(() => null);
        const amount = Number(data?.amount ?? 0);
        const regularAmount = Number(data?.regular_amount ?? 0);

        if (amount > 0) {
          if (regularAmount > amount) {
            basePrice = round2(regularAmount);
            promoPrice = round2(amount);
          } else {
            basePrice = round2(amount);
            promoPrice = null;
          }
        }

        if (data?.metadata?.promotion_type) {
          const promoType = String(data.metadata.promotion_type).toUpperCase();
          if (promoType.includes("WHOLESALE") || promoType.includes("VOLUME")) {
            hasWholesale = true;
          }
        }
      }
    } catch {
      // Mantém fallback seguro dos campos do próprio item
    }
  }

  const activePrice = round2(promoPrice ?? basePrice);
  return {
    basePrice: round2(basePrice),
    promoPrice,
    activePrice,
    hasWholesale,
  };
}

/**
 * Consulta tarifa exata de venda na API `/sites/MLB/listing_prices` com cache por chave.
 */
async function fetchListingFeeExact(
  activePrice: number,
  listingTypeId: string,
  categoryId: string | undefined,
  accessToken: string,
  feeCache: Map<string, { amount: number; pct: number }>
): Promise<{ saleFeeAmount: number; saleFeePct: number }> {
  if (activePrice <= 0) {
    return { saleFeeAmount: 0, saleFeePct: 0 };
  }

  const cacheKey = `${categoryId || "none"}|${listingTypeId}|${activePrice.toFixed(2)}`;
  const cached = feeCache.get(cacheKey);
  if (cached) {
    return { saleFeeAmount: cached.amount, saleFeePct: cached.pct };
  }

  try {
    const params = new URLSearchParams({
      price: activePrice.toFixed(2),
      listing_type_id: listingTypeId,
    });
    if (categoryId) {
      params.set("category_id", categoryId);
    }

    const res = await fetchMlWithRetry(
      `${ML_API_BASE}/sites/MLB/listing_prices?${params.toString()}`,
      accessToken,
      2
    );

    if (res.ok) {
      const data = await res.json().catch(() => null);
      const entry = Array.isArray(data) ? data[0] : data;
      const feeAmount = Number(entry?.sale_fee_amount ?? 0);
      const pctFromDetails = Number(entry?.sale_fee_details?.percentage_fee ?? 0);
      const computedPct =
        pctFromDetails > 0
          ? pctFromDetails
          : activePrice > 0 && feeAmount > 0
          ? round2((feeAmount / activePrice) * 100)
          : 0;

      if (Number.isFinite(feeAmount) && feeAmount >= 0) {
        const result = { amount: round2(feeAmount), pct: round2(computedPct) };
        feeCache.set(cacheKey, result);
        return { saleFeeAmount: result.amount, saleFeePct: result.pct };
      }
    }
  } catch {
    // Fallback controlado
  }

  return { saleFeeAmount: 0, saleFeePct: 0 };
}

/**
 * Consulta custo real de envio/operação pago pelo vendedor via
 * `/users/{USER_ID}/shipping_options/free?item_id={ITEM_ID}&item_price={ACTIVE_PRICE}`.
 *
 * No Mercado Livre Brasil (tabela vigente por faixa de preço e peso), anúncios Mercado Envios (`me2`)
 * novos possuem encargo de envio/custo operacional por unidade mesmo abaixo de R$ 79 (`free_shipping = false`,
 * `free_shipping_by_meli = true`, ex.: R$ 5,65 / R$ 6,85 / R$ 8,15), enquanto anúncios fora do ME2
 * (`mode = "not_specified"` / `"custom"`) só têm frete vendedor quando `free_shipping = true`.
 */
async function fetchShippingCostExact(
  sellerId: string | number,
  item: MlItemRaw,
  activePrice: number,
  accessToken: string
): Promise<{ shippingCostAmount: number; freeShipping: boolean; shippingModeLabel: string }> {
  const freeShipping = Boolean(item.shipping?.free_shipping);
  const shippingMode = String(item.shipping?.mode || "").toLowerCase();
  const isMe2 = shippingMode === "me2";
  const isUsed = String(item.condition || "new").toLowerCase() === "used";
  const effectivePrice = activePrice > 0 ? activePrice : Number(item.price || 0);
  const shippingModeLabel = freeShipping
    ? "Você oferece frete grátis"
    : "Envio por conta do comprador";

  if (!freeShipping && !isMe2) {
    return {
      shippingCostAmount: 0,
      freeShipping: false,
      shippingModeLabel,
    };
  }

  if (!freeShipping && isMe2 && isUsed && effectivePrice >= 79) {
    return {
      shippingCostAmount: 0,
      freeShipping: false,
      shippingModeLabel,
    };
  }

  try {
    const query = new URLSearchParams({
      item_id: item.id,
    });
    if (effectivePrice > 0) {
      query.set("item_price", effectivePrice.toFixed(2));
    }
    const url = `${ML_API_BASE}/users/${encodeURIComponent(
      String(sellerId)
    )}/shipping_options/free?${query.toString()}`;
    const res = await fetchMlWithRetry(url, accessToken, 2);

    if (res.ok) {
      const data = await res.json().catch(() => null);
      const allCountry = data?.coverage?.all_country;
      const listCost = Number(
        allCountry?.list_cost ??
          allCountry?.cost ??
          data?.list_cost ??
          0
      );
      const freeByMeli = Boolean(allCountry?.free_shipping_by_meli);
      const sellerPaysMlShipping =
        freeShipping || (isMe2 && !isUsed) || freeByMeli || (isMe2 && effectivePrice < 79);

      if (Number.isFinite(listCost) && listCost >= 0) {
        return {
          shippingCostAmount: sellerPaysMlShipping ? round2(listCost) : 0,
          freeShipping,
          shippingModeLabel,
        };
      }
    }
  } catch {
    // Silencioso
  }

  return {
    shippingCostAmount: 0,
    freeShipping,
    shippingModeLabel,
  };
}

interface MlPerformanceRuleRaw {
  key?: string;
  status?: string;
  wordings?: {
    title?: string;
    link?: string;
  };
}

interface MlPerformanceVariableRaw {
  key?: string;
  status?: string;
  title?: string;
  rules?: MlPerformanceRuleRaw[];
}

interface MlPerformanceBucketRaw {
  key?: string;
  type?: string;
  status?: string;
  variables?: MlPerformanceVariableRaw[];
}

interface MlPerformancePayloadRaw {
  score?: number;
  level?: string;
  level_wording?: string;
  buckets?: MlPerformanceBucketRaw[];
}

export interface ItemPerformanceAndExperience {
  healthScore: number | null;
  pendingGoalsCount: number;
  recommendationTitle: string | null;
  recommendationAction: string | null;
  recommendationButton: string | null;
  missingVideo: boolean;
  experienceStatus: string | null;
  experienceColor: string | null;
  experienceScore: number | null;
}

function resolveFriendlyRecommendation(
  pendingVars: Array<{ bucketKey: string; variable: MlPerformanceVariableRaw }>
): { title: string | null; action: string | null; button: string | null } {
  if (pendingVars.length === 0) {
    return { title: null, action: null, button: null };
  }

  // 1. Regra "Adicione preços de atacado" (`UP_PRICE_PER_QUANTITY`) — prioridade máxima comercial no ML
  const hasWholesaleRule = pendingVars.some((entry) =>
    (entry.variable.rules || []).some(
      (r) => r.status === "PENDING" && String(r.key || "").includes("PRICE_PER_QUANTITY")
    )
  );
  if (hasWholesaleRule) {
    return {
      title: "Adicione preços de atacado",
      action: "Venda em maior quantidade e pague menos custos.",
      button: "Adicionar preços de atacado",
    };
  }

  // 2. Regra "Ofereça envios no mesmo dia" (`UP_ME_FLEX_ITEM_OPTIN`)
  const hasFlexOptin = pendingVars.some((entry) =>
    String(entry.variable.key || "").includes("FLEX_ITEM_OPTIN")
  );
  if (hasFlexOptin) {
    return {
      title: "Ofereça envios no mesmo dia",
      action: "Atraia mais compradores.",
      button: "Oferecer envio",
    };
  }

  // 3. Promoção (`UP_PROMOTIONS`)
  const hasPromoGoal = pendingVars.some((entry) =>
    String(entry.variable.key || "").includes("PROMOTION")
  );
  if (hasPromoGoal) {
    return {
      title: "Participe de uma promoção",
      action: "Destaque seu anúncio para receber mais visitas.",
      button: "Criar promoção",
    };
  }

  // 4. Frete grátis (`UP_FREE_SHIPPING`)
  const hasFreeShipGoal = pendingVars.some((entry) =>
    String(entry.variable.key || "").includes("FREE_SHIPPING")
  );
  if (hasFreeShipGoal) {
    return {
      title: "Ofereça frete grátis",
      action: "Torne seu anúncio mais competitivo.",
      button: "Configurar envio",
    };
  }

  // 5. Vídeo / Clip (`UP_SHORTS`)
  const hasVideoGoal = pendingVars.some((entry) =>
    String(entry.variable.key || "").includes("SHORTS")
  );
  if (hasVideoGoal) {
    return {
      title: "Adicione um clip (vídeo)",
      action: "Vídeos curtos aumentam a conversão do anúncio.",
      button: "Adicionar vídeo",
    };
  }

  // 6. Qualquer outra pendência oficial retornada pela API
  const first = pendingVars[0].variable;
  const firstPendingRule = (first.rules || []).find((r) => r.status === "PENDING");
  const ruleTitle = firstPendingRule?.wordings?.title?.trim() || null;
  const varTitle = first.title?.trim() || null;

  return {
    title: ruleTitle || varTitle || null,
    action: ruleTitle && varTitle && ruleTitle !== varTitle ? varTitle : null,
    button: firstPendingRule?.wordings?.link?.trim() || "Revisar no ML",
  };
}

/**
 * Consulta em lote otimizado (deduplicado por `user_product_id`!) os dois endpoints oficiais
 * modernos da Central de Vendedores do Mercado Livre:
 *  - `GET /item/{ITEM_ID}/performance` (Score real ex: 89 / 67, objetivos por MLB e "Sem vídeo")
 *  - `GET /reputation/items/{ITEM_ID}/purchase_experience/integrators?locale=pt_BR` (Experiência ex: "Muito bem!")
 */
async function fetchPerformanceAndExperienceMap(
  items: MlItemRaw[],
  accessToken: string
): Promise<Map<string, ItemPerformanceAndExperience>> {
  const resultByItemId = new Map<string, ItemPerformanceAndExperience>();

  const groupsByUp = new Map<string, MlItemRaw[]>();
  for (const item of items) {
    const upKey =
      item.user_product_id?.trim() ||
      item.variations?.[0]?.user_product_id?.trim() ||
      `ITEM_${item.id}`;
    const list = groupsByUp.get(upKey) || [];
    list.push(item);
    groupsByUp.set(upKey, list);
  }

  await runWithConcurrency(Array.from(groupsByUp.values()), 8, async (siblingItems) => {
    const primaryItem =
      siblingItems.find((i) => String(i.status || "").toLowerCase() === "active") ||
      siblingItems[0];

    const [perfRes, expRes] = await Promise.all([
      fetchMlWithRetry(
        `${ML_API_BASE}/item/${encodeURIComponent(primaryItem.id)}/performance`,
        accessToken,
        2,
        { "Accept-Language": "pt-BR" }
      ).catch(() => null),
      fetchMlWithRetry(
        `${ML_API_BASE}/reputation/items/${encodeURIComponent(
          primaryItem.id
        )}/purchase_experience/integrators?locale=pt_BR`,
        accessToken,
        1
      ).catch(() => null),
    ]);

    const perfData: MlPerformancePayloadRaw | null =
      perfRes && perfRes.ok ? await perfRes.json().catch(() => null) : null;

    let experienceStatus: string | null = null;
    let experienceColor: string | null = null;
    let experienceScore: number | null = null;

    if (expRes && expRes.ok) {
      const expJson = await expRes.json().catch(() => null);
      const rep = expJson?.reputation;
      if (rep && typeof rep === "object") {
        const rawColor = typeof rep.color === "string" ? rep.color.toLowerCase() : null;
        const rawVal = Number(rep.value ?? NaN);
        const rawText = typeof rep.text === "string" ? rep.text.trim() : "";

        experienceColor = rawColor;
        experienceScore =
          Number.isFinite(rawVal) && rawVal >= 0
            ? Math.min(100, Math.round(rawVal))
            : null;
        if (rawColor === "green" && experienceScore !== null && experienceScore >= 90) {
          experienceStatus = "Muito bem!";
        } else if (rawText && rawText.toLowerCase() !== "sem dados") {
          experienceStatus = rawText;
        }
      }
    }

    const buckets = Array.isArray(perfData?.buckets) ? perfData!.buckets! : [];
    const rawPerfScore = Number(perfData?.score ?? NaN);

    for (const sibling of siblingItems) {
      const fallbackHealth =
        typeof sibling.health === "number" && sibling.health > 0
          ? Math.round(sibling.health <= 1 ? sibling.health * 100 : sibling.health)
          : null;

      const healthScore =
        Number.isFinite(rawPerfScore) && rawPerfScore >= 0
          ? Math.min(100, Math.max(0, Math.round(rawPerfScore)))
          : fallbackHealth;

      // Filtra APENAS o bucket compartilhado `USER_PRODUCT` + o bucket específico deste `MLB`
      const relevantBuckets = buckets.filter((b) => {
        const k = String(b.key || "").toUpperCase();
        const t = String(b.type || "").toUpperCase();
        return t === "USER_PRODUCT" || k === "USER_PRODUCT" || k === sibling.id.toUpperCase();
      });

      const pendingVars: Array<{ bucketKey: string; variable: MlPerformanceVariableRaw }> = [];
      let missingVideo = false;

      for (const b of relevantBuckets) {
        for (const v of b.variables || []) {
          if (String(v.status || "").toUpperCase() === "PENDING") {
            pendingVars.push({ bucketKey: String(b.key || ""), variable: v });
            if (String(v.key || "").toUpperCase().includes("SHORTS")) {
              missingVideo = true;
            }
          }
        }
      }

      const rec = resolveFriendlyRecommendation(pendingVars);

      resultByItemId.set(sibling.id, {
        healthScore,
        pendingGoalsCount: pendingVars.length,
        recommendationTitle: rec.title,
        recommendationAction: rec.action,
        recommendationButton: rec.button,
        missingVideo,
        experienceStatus,
        experienceColor,
        experienceScore,
      });
    }
  });

  return resultByItemId;
}

/**
 * Enriquece um lote de `itemIds` (tipicamente ~90 anúncios de famílias completas) com todas as
 * métricas reais do Mercado Livre (preços, atacado, tarifas, frete, visitas 7d, vendas/unidades 7d,
 * performance/qualidade e experiência de compra).
 */
export async function extractCatalogBatchByItemIds(
  sellerId: string | number,
  itemIds: string[],
  accessToken: string,
  precomputedOrderMetrics?: PaidOrdersMetricsMaps
): Promise<{
  enrichedItems: EnrichedMlItemData[];
  normalized: NormalizedMlCatalogBatch;
  closedItemIds: string[];
  failedItemIds: string[];
}> {
  if (itemIds.length === 0) {
    return {
      enrichedItems: [],
      normalized: { families: [], variations: [], saleOptions: [] },
      closedItemIds: [],
      failedItemIds: [],
    };
  }

  const [multigetResult, visits7dMap, orderMetrics] = await Promise.all([
    fetchItemsMultigetDetailed(itemIds, accessToken),
    fetchVisits7dByItem(itemIds, accessToken),
    precomputedOrderMetrics
      ? Promise.resolve(precomputedOrderMetrics)
      : fetchPaidOrdersMetricsByItem(sellerId, accessToken),
  ]);

  const rawItems = multigetResult.items;
  if (rawItems.length === 0) {
    return {
      enrichedItems: [],
      normalized: { families: [], variations: [], saleOptions: [] },
      closedItemIds: multigetResult.closedIds,
      failedItemIds: multigetResult.failedIds,
    };
  }

  const perfExpMap = await fetchPerformanceAndExperienceMap(rawItems, accessToken);
  const feeCache = new Map<string, { amount: number; pct: number }>();

  const enrichedItems = await runWithConcurrency(
    rawItems,
    DEFAULT_CONCURRENCY,
    async (item) => {
      const listingTypeId = item.listing_type_id || "gold_special";

      const priceInfo = await fetchSalePriceExact(item, accessToken);

      const [feeInfo, shippingInfo] = await Promise.all([
        fetchListingFeeExact(
          priceInfo.activePrice,
          listingTypeId,
          item.category_id,
          accessToken,
          feeCache
        ),
        fetchShippingCostExact(
          sellerId,
          item,
          priceInfo.activePrice,
          accessToken
        ),
      ]);

      const netReceiveAmount = round2(
        Math.max(
          0,
          priceInfo.activePrice - feeInfo.saleFeeAmount - shippingInfo.shippingCostAmount
        )
      );

      const mlbKey = item.id.toUpperCase();
      const visits7d = visits7dMap.get(item.id) ?? visits7dMap.get(mlbKey) ?? 0;
      const sales7d = orderMetrics.sales7d.get(mlbKey) ?? 0;
      const sales30d = orderMetrics.sales30d.get(mlbKey) ?? 0;
      const units7d = orderMetrics.units7d.get(mlbKey) ?? sales7d;
      const units30d = orderMetrics.units30d.get(mlbKey) ?? sales30d;
      const conversionRate7d = visits7d > 0 ? round2((sales7d / visits7d) * 100) : 0;

      const perfInfo = perfExpMap.get(item.id);

      return {
        item,
        basePrice: priceInfo.basePrice,
        promoPrice: priceInfo.promoPrice,
        activePrice: priceInfo.activePrice,
        hasWholesale: priceInfo.hasWholesale,
        saleFeeAmount: feeInfo.saleFeeAmount,
        saleFeePct: feeInfo.saleFeePct,
        shippingCostAmount: shippingInfo.shippingCostAmount,
        freeShipping: shippingInfo.freeShipping,
        shippingModeLabel: shippingInfo.shippingModeLabel,
        shippingLogisticType: mapLogisticType(item.shipping?.logistic_type),
        netReceiveAmount,
        visits7d,
        sales7d,
        sales30d,
        units7d,
        units30d,
        conversionRate7d,
        healthScore: perfInfo?.healthScore ?? null,
        pendingGoalsCount: perfInfo?.pendingGoalsCount ?? 0,
        recommendationTitle: perfInfo?.recommendationTitle ?? null,
        recommendationAction: perfInfo?.recommendationAction ?? null,
        recommendationButton: perfInfo?.recommendationButton ?? null,
        missingVideo: perfInfo?.missingVideo ?? false,
        experienceStatus: perfInfo?.experienceStatus ?? null,
        experienceColor: perfInfo?.experienceColor ?? null,
        experienceScore: perfInfo?.experienceScore ?? null,
      };
    }
  );

  const normalized = normalizeCatalogHierarchy(enrichedItems);

  return {
    enrichedItems,
    normalized,
    closedItemIds: multigetResult.closedIds,
    failedItemIds: multigetResult.failedIds,
  };
}

/**
 * Orquestra o pipeline completo de extração da API do Mercado Livre para uma conta de vendedor.
 */
export async function extractMercadoLivreCatalog(
  sellerId: string | number,
  accessToken: string
): Promise<{
  totalFound: number;
  authFailedStatus?: number;
  enrichedItems: EnrichedMlItemData[];
  normalized: NormalizedMlCatalogBatch;
}> {
  const discovery = await discoverSellerFamilyBatches(sellerId, accessToken, 120);
  if (discovery.authFailedStatus && discovery.totalItems === 0) {
    return {
      totalFound: 0,
      authFailedStatus: discovery.authFailedStatus,
      enrichedItems: [],
      normalized: { families: [], variations: [], saleOptions: [] },
    };
  }

  if (discovery.totalItems === 0) {
    return {
      totalFound: 0,
      enrichedItems: [],
      normalized: { families: [], variations: [], saleOptions: [] },
    };
  }

  const orderMetrics = await fetchPaidOrdersMetricsByItem(sellerId, accessToken);
  const allEnriched: EnrichedMlItemData[] = [];

  for (const batchIds of discovery.batches) {
    const { enrichedItems } = await extractCatalogBatchByItemIds(
      sellerId,
      batchIds,
      accessToken,
      orderMetrics
    );
    allEnriched.push(...enrichedItems);
  }

  const normalized = normalizeCatalogHierarchy(allEnriched);

  return {
    totalFound: allEnriched.length,
    enrichedItems: allEnriched,
    normalized,
  };
}
