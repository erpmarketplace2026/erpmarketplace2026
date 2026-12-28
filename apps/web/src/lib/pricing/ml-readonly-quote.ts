import { Decimal } from "./decimal";
import {
  hasPricingPermission,
  PricingApiError,
  type PricingDbClient,
  type PricingTenantAuthContext,
} from "./feature-flag";
import { createDefaultSeedMarketplaceFeeRules } from "./seed-profiles";
import type { MarketplaceFeeRuleSet, ValueOrigin } from "./types";

const ML_QUOTE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutos
const MAX_CACHE_ENTRIES_PER_LISTING = 15;
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minuto
const DEFAULT_MAX_LIVE_CALLS_PER_USER_WRITE = 60;
const DEFAULT_MAX_LIVE_CALLS_PER_USER_READONLY = 30;
const DEFAULT_MAX_LIVE_CALLS_PER_ORG = 180;

const userQuoteTimestamps = new Map<string, number[]>();
const orgQuoteTimestamps = new Map<string, number[]>();

export function resetMlQuoteRateLimiterForTests(): void {
  userQuoteTimestamps.clear();
  orgQuoteTimestamps.clear();
}

function consumeMlLiveQuoteRateLimit(params: {
  tenant: PricingTenantAuthContext;
  canWriteCache: boolean;
  maxPerUserOverride?: number;
  maxPerOrgOverride?: number;
  nowMs?: number;
}): void {
  const now = params.nowMs ?? Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;

  const userKey = `${params.tenant.organizationId}:${params.tenant.userId}`;
  const orgKey = params.tenant.organizationId;

  const maxUser =
    params.maxPerUserOverride ??
    (params.canWriteCache
      ? DEFAULT_MAX_LIVE_CALLS_PER_USER_WRITE
      : DEFAULT_MAX_LIVE_CALLS_PER_USER_READONLY);
  const maxOrg = params.maxPerOrgOverride ?? DEFAULT_MAX_LIVE_CALLS_PER_ORG;

  const recentUser = (userQuoteTimestamps.get(userKey) ?? []).filter((t) => t > cutoff);
  if (recentUser.length >= maxUser) {
    throw new PricingApiError(
      429,
      "ML_QUOTE_RATE_LIMITED",
      `Limite de cotações em tempo real ao Mercado Livre atingido (${maxUser}/min para seu perfil). Aguarde alguns instantes ou utilize os valores em cache.`
    );
  }

  const recentOrg = (orgQuoteTimestamps.get(orgKey) ?? []).filter((t) => t > cutoff);
  if (recentOrg.length >= maxOrg) {
    throw new PricingApiError(
      429,
      "ML_QUOTE_ORG_RATE_LIMITED",
      `Limite organizacional de cotações ao Mercado Livre atingido (${maxOrg}/min). Aguarde alguns instantes.`
    );
  }

  recentUser.push(now);
  recentOrg.push(now);
  userQuoteTimestamps.set(userKey, recentUser);
  orgQuoteTimestamps.set(orgKey, recentOrg);
}

function pruneAndCapQuoteCache(
  existingMap: Record<string, any>,
  newKey: string,
  newEntry: Record<string, any>,
  nowMs: number
): Record<string, any> {
  const validEntries: Array<[string, any, number]> = [];
  for (const [k, v] of Object.entries(existingMap)) {
    if (k === newKey || !v || typeof v !== "object") continue;
    const ts = Date.parse(String(v.quotedAt || ""));
    if (Number.isFinite(ts) && nowMs - ts <= ML_QUOTE_CACHE_TTL_MS) {
      validEntries.push([k, v, ts]);
    }
  }

  validEntries.sort((a, b) => b[2] - a[2]);
  const kept = validEntries.slice(0, MAX_CACHE_ENTRIES_PER_LISTING - 1);
  const nextMap: Record<string, any> = {};
  for (const [k, v] of kept) {
    nextMap[k] = v;
  }
  nextMap[newKey] = newEntry;
  return nextMap;
}

async function assertSellerAndItemBelongToOrganization(params: {
  db: PricingDbClient;
  organizationId: string;
  sellerId: string;
  cleanMlb: string;
  canonicalListingKey: string;
}): Promise<void> {
  const { db, organizationId, sellerId, cleanMlb, canonicalListingKey } = params;

  const expectedPrefix = `mercadolivre:${sellerId}:${cleanMlb}:`;
  if (!canonicalListingKey.startsWith(expectedPrefix)) {
    throw new PricingApiError(
      400,
      "CANONICAL_KEY_MISMATCH",
      "A chave canônica informada não corresponde à conta e ao anúncio Mercado Livre solicitados."
    );
  }

  // 1. Confirma que `sellerId` pertence a uma conta Mercado Livre da própria organização
  const { data: integrationRow } = await db
    .from("marketplace_integrations")
    .select("id, seller_id")
    .eq("organization_id", organizationId)
    .eq("platform", "mercadolivre")
    .eq("seller_id", sellerId)
    .maybeSingle();

  if (!integrationRow) {
    throw new PricingApiError(
      403,
      "SELLER_NOT_IN_ORGANIZATION",
      "A conta Mercado Livre informada não pertence a esta organização."
    );
  }

  // 2. Confirma que o anúncio (`cleanMlb`) pertence a esta loja e organização no catálogo sincronizado
  const [{ data: saleOptRows }, { data: mirrorRows }] = await Promise.all([
    db
      .from("ml_sale_options")
      .select("item_id")
      .eq("organization_id", organizationId)
      .eq("seller_id", sellerId)
      .eq("item_id", cleanMlb)
      .limit(1),
    db
      .from("my_listings")
      .select("external_id")
      .eq("organization_id", organizationId)
      .eq("platform", "mercadolivre")
      .eq("seller_id", sellerId)
      .eq("external_id", cleanMlb)
      .limit(1),
  ]);

  const foundInSaleOptions = Array.isArray(saleOptRows) && saleOptRows.length > 0;
  const foundInMirror = Array.isArray(mirrorRows) && mirrorRows.length > 0;

  if (!foundInSaleOptions && !foundInMirror) {
    throw new PricingApiError(
      404,
      "LISTING_NOT_IN_ORGANIZATION",
      "O anúncio Mercado Livre informado não foi encontrado nesta loja/organização."
    );
  }
}

export interface MlReadOnlyQuoteResult {
  simulatedPriceRs: string;
  listingType: "classic" | "premium";
  commissionPctPoints: string;
  commissionAmountRs: string;
  fixedFeeRs: string;
  saleFeeAmountRs: string;
  sellerShippingRs: string;
  origin: ValueOrigin;
  fromCache: boolean;
  cachePersisted: boolean;
  usedLocalFallback: boolean;
  quotedAt: string;
  message: string;
}

/**
 * Cotação ESTRITAMENTE SOMENTE LEITURA (`GET`) na API oficial do Mercado Livre,
 * acionada exclusivamente por ação explícita do usuário ("Cotar à API ML"):
 * - NUNCA envia `POST`, `PUT`, `PATCH` ou `DELETE` ao Mercado Livre.
 * - Valida previamente que `sellerId` e `externalItemId` pertencem à organização autenticada.
 * - Consulta cache local em `pricing_listing_overrides.cached_ml_quote` (TTL 30 min, máx 15 entradas).
 * - Limita abuso por janela deslizante por usuário e organização.
 * - Gravação do cache ocorre SOMENTE quando o usuário possui permissão de escrita (`draft`: `finance+`),
 *   preservando colunas existentes do override; `read_only` nunca grava no banco.
 */
export async function quoteMlFeeAndShippingReadOnly(params: {
  db: PricingDbClient;
  tenant: PricingTenantAuthContext;
  canonicalListingKey: string;
  sellerId: string;
  externalItemId: string;
  simulatedPriceRs: string;
  listingType: "classic" | "premium";
  categoryId?: string;
  freeShipping?: boolean;
  resolveAccessToken: (sellerId: string) => Promise<string | null>;
  fetchFn?: typeof fetch;
  rateLimitMaxPerUser?: number;
  rateLimitMaxPerOrg?: number;
}): Promise<MlReadOnlyQuoteResult> {
  const {
    db,
    tenant,
    canonicalListingKey,
    sellerId,
    externalItemId,
    listingType,
    fetchFn = fetch,
  } = params;

  const priceDec = Decimal.from(params.simulatedPriceRs).round(2);
  const priceFixed = priceDec.toFixed(2);
  const cleanMlb = `MLB${externalItemId.replace(/^MLB-?/i, "").trim()}`;
  const cacheKey = `v2|${priceFixed}|${listingType}`;

  // 0. Validação multi-tenant estrita de propriedade da loja e do anúncio
  await assertSellerAndItemBelongToOrganization({
    db,
    organizationId: tenant.organizationId,
    sellerId,
    cleanMlb,
    canonicalListingKey,
  });

  const canWriteCache = hasPricingPermission(tenant, "draft");

  // 1. Verifica cache por anúncio na própria organização (cache hit não consome cota externa)
  const { data: overrideRow } = await db
    .from("pricing_listing_overrides")
    .select("id, cached_ml_quote")
    .eq("organization_id", tenant.organizationId)
    .eq("canonical_listing_key", canonicalListingKey)
    .maybeSingle();

  const cachedMap =
    overrideRow?.cached_ml_quote && typeof overrideRow.cached_ml_quote === "object"
      ? (overrideRow.cached_ml_quote as Record<string, any>)
      : {};

  const cachedEntry = cachedMap[cacheKey];
  if (cachedEntry && cachedEntry.quotedAt) {
    const ageMs = Date.now() - Date.parse(String(cachedEntry.quotedAt));
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= ML_QUOTE_CACHE_TTL_MS) {
      const cachedSaleFee = Decimal.from(cachedEntry.saleFeeAmountRs ?? 0);
      const cachedFixed = Decimal.from(cachedEntry.fixedFeeRs ?? 0);
      const cachedCommRs =
        cachedEntry.commissionAmountRs !== undefined
          ? String(cachedEntry.commissionAmountRs)
          : Decimal.max(Decimal.ZERO, cachedSaleFee.sub(cachedFixed)).toFixed(2);

      return {
        simulatedPriceRs: priceFixed,
        listingType,
        commissionPctPoints: String(cachedEntry.commissionPctPoints),
        commissionAmountRs: cachedCommRs,
        fixedFeeRs: String(cachedEntry.fixedFeeRs),
        saleFeeAmountRs: String(cachedEntry.saleFeeAmountRs),
        sellerShippingRs: String(cachedEntry.sellerShippingRs),
        origin: "ml_live_quote_readonly",
        fromCache: true,
        cachePersisted: false,
        usedLocalFallback: false,
        quotedAt: String(cachedEntry.quotedAt),
        message: "Cotação oficial do Mercado Livre recuperada do cache recente (somente leitura).",
      };
    }
  }

  // 2. Proteção contra abuso antes de disparar chamada HTTP externa
  consumeMlLiveQuoteRateLimit({
    tenant,
    canWriteCache,
    maxPerUserOverride: params.rateLimitMaxPerUser,
    maxPerOrgOverride: params.rateLimitMaxPerOrg,
  });

  // Helper de fallback local configurável
  const buildLocalFallback = async (reason: string): Promise<MlReadOnlyQuoteResult> => {
    const { data: ruleRows } = await db
      .from("pricing_marketplace_fee_rules")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("platform", "mercadolivre")
      .eq("is_active", true);

    const specific = (ruleRows ?? []).find((r: any) => r.seller_id === sellerId);
    const generic = (ruleRows ?? []).find((r: any) => !r.seller_id || r.seller_id === "");
    const ruleSet: MarketplaceFeeRuleSet =
      specific || generic
        ? {
            id: String((specific || generic).id),
            platform: "mercadolivre",
            name: String((specific || generic).name),
            origin: "profile_default",
            tiers: (specific || generic).tiers ?? [],
          }
        : createDefaultSeedMarketplaceFeeRules().mercadolivre;

    const tier =
      ruleSet.tiers.find((t) => {
        const minP = Decimal.from(t.minPrice);
        const maxP = t.maxPrice !== null ? Decimal.from(t.maxPrice) : null;
        return priceDec.gte(minP) && (maxP === null || priceDec.lt(maxP));
      }) ?? ruleSet.tiers[ruleSet.tiers.length - 1];

    const commPct = Decimal.from(
      tier?.commissionPctPoints ?? (listingType === "premium" ? "16.50" : "11.50")
    );
    const fixedFee = Decimal.from(tier?.fixedFeeRs ?? (priceDec.lt("79") ? "6.00" : "0.00"));
    const variableCommAmt = priceDec.mul(Decimal.fromPctPoints(commPct)).round(2);
    const saleFeeAmt = variableCommAmt.add(fixedFee);
    const mustFreeShip =
      Boolean(tier?.freeShippingMandatory) || Boolean(params.freeShipping) || priceDec.gte("79");
    const shipCost = mustFreeShip ? Decimal.from(tier?.sellerShippingRs ?? "20.45") : Decimal.ZERO;

    return {
      simulatedPriceRs: priceFixed,
      listingType,
      commissionPctPoints: commPct.toFixed(2),
      commissionAmountRs: variableCommAmt.toFixed(2),
      fixedFeeRs: fixedFee.toFixed(2),
      saleFeeAmountRs: saleFeeAmt.toFixed(2),
      sellerShippingRs: shipCost.toFixed(2),
      origin: "profile_default",
      fromCache: false,
      cachePersisted: false,
      usedLocalFallback: true,
      quotedAt: new Date().toISOString(),
      message: `${reason} Aplicada tabela configurável local da organização.`,
    };
  };

  // 3. Obtém token OAuth estritamente da própria organização
  const token = await params.resolveAccessToken(sellerId).catch(() => null);
  if (!token) {
    return buildLocalFallback("Token OAuth da loja Mercado Livre indisponível no momento.");
  }

  const listingTypeId = listingType === "premium" ? "gold_pro" : "gold_special";
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };

  let categoryId = params.categoryId?.trim() || "";
  let itemFreeShipping = Boolean(params.freeShipping);
  let shippingMode = "me2";
  let itemCondition = "new";

  try {
    const itemRes = await fetchFn(
      `https://api.mercadolibre.com/items/${encodeURIComponent(cleanMlb)}`,
      { method: "GET", headers, cache: "no-store" }
    );
    if (itemRes.ok) {
      const itemJson = await itemRes.json().catch(() => null);
      if (itemJson && String(itemJson.seller_id || "") && String(itemJson.seller_id) !== sellerId) {
        throw new PricingApiError(
          403,
          "SELLER_MISMATCH",
          "O anúncio informado não pertence à conta Mercado Livre selecionada."
        );
      }
      if (!categoryId && itemJson?.category_id) {
        categoryId = String(itemJson.category_id);
      }
      if (itemJson?.shipping?.free_shipping !== undefined) {
        itemFreeShipping = Boolean(itemJson.shipping.free_shipping);
      }
      if (itemJson?.shipping?.mode) {
        shippingMode = String(itemJson.shipping.mode).toLowerCase();
      }
      if (itemJson?.condition) {
        itemCondition = String(itemJson.condition).toLowerCase();
      }
    }
  } catch (err) {
    if (err instanceof PricingApiError) throw err;
  }

  const lpQuery = new URLSearchParams({
    price: priceFixed,
    listing_type_id: listingTypeId,
  });
  if (categoryId) {
    lpQuery.set("category_id", categoryId);
  }

  // No Mercado Livre Brasil, qualquer anúncio Mercado Envios (`me2`) novo paga `list_cost` em todas as faixas
  // (inclusive < R$ 79 via `free_shipping_by_meli`, ex.: R$ 5,65 / R$ 6,85 / R$ 8,15). Apenas itens fora do ME2
  // (`not_specified` / `custom`) sem frete grátis ou usados >= R$ 79 sem frete grátis ficam isentos.
  const isNonMe2 = shippingMode === "not_specified" || shippingMode === "custom";
  const isUsed = itemCondition === "used";
  const shouldQuoteSellerShipping =
    itemFreeShipping || (!isNonMe2 && (!isUsed || priceDec.lt("79.00")));

  const shipQuery = new URLSearchParams({
    item_id: cleanMlb,
    item_price: priceFixed,
  });

  try {
    const [lpRes, shipRes] = await Promise.all([
      fetchFn(
        `https://api.mercadolibre.com/sites/MLB/listing_prices?${lpQuery.toString()}`,
        { method: "GET", headers, cache: "no-store" }
      ),
      shouldQuoteSellerShipping
        ? fetchFn(
            `https://api.mercadolibre.com/users/${encodeURIComponent(
              sellerId
            )}/shipping_options/free?${shipQuery.toString()}`,
            { method: "GET", headers, cache: "no-store" }
          ).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (!lpRes.ok) {
      return buildLocalFallback(
        `API de tarifas do Mercado Livre retornou status ${lpRes.status}.`
      );
    }

    const lpData = await lpRes.json().catch(() => null);
    const entry = Array.isArray(lpData)
      ? lpData.find((x: any) => x?.listing_type_id === listingTypeId) ?? lpData[0]
      : lpData;
    if (!entry || entry.sale_fee_amount === undefined) {
      return buildLocalFallback("Resposta de tarifas do Mercado Livre sem dados.");
    }

    const saleFeeAmt = Decimal.from(entry.sale_fee_amount ?? 0);
    const pctDetails =
      entry.sale_fee_details?.percentage_fee !== undefined
        ? Decimal.from(entry.sale_fee_details.percentage_fee)
        : priceDec.gt(Decimal.ZERO)
        ? saleFeeAmt.div(priceDec).toPctPoints()
        : Decimal.ZERO;
    const fixedDetails =
      entry.sale_fee_details?.fixed_fee !== undefined
        ? Decimal.from(entry.sale_fee_details.fixed_fee)
        : Decimal.max(
            Decimal.ZERO,
            saleFeeAmt.sub(priceDec.mul(Decimal.fromPctPoints(pctDetails)))
          );
    const commissionAmt = Decimal.max(Decimal.ZERO, saleFeeAmt.sub(fixedDetails));

    let shipCost = Decimal.ZERO;
    if (shouldQuoteSellerShipping && shipRes && shipRes.ok) {
      const shipJson = await shipRes.json().catch(() => null);
      const allCountry = shipJson?.coverage?.all_country;
      const rawListCost =
        allCountry?.list_cost ??
        allCountry?.cost ??
        shipJson?.list_cost ??
        0;
      const freeByMeli = Boolean(allCountry?.free_shipping_by_meli);
      const sellerPays =
        itemFreeShipping || (!isNonMe2 && !isUsed) || freeByMeli || (!isNonMe2 && priceDec.lt("79.00"));
      if (sellerPays) {
        shipCost = Decimal.from(rawListCost);
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const quoteEntry = {
      commissionPctPoints: pctDetails.toFixed(2),
      commissionAmountRs: commissionAmt.toFixed(2),
      fixedFeeRs: fixedDetails.toFixed(2),
      saleFeeAmountRs: saleFeeAmt.toFixed(2),
      sellerShippingRs: shipCost.toFixed(2),
      quotedAt: nowIso,
    };

    // 4. Escrita do cache passa estritamente pelas travas de feature flag (já validada) e papel (`draft` = finance+)
    let cachePersisted = false;
    if (canWriteCache) {
      const updatedCache = pruneAndCapQuoteCache(cachedMap, cacheKey, quoteEntry, nowMs);
      const externalVariationId = canonicalListingKey.split(":")[3] || "root";

      if (overrideRow?.id) {
        const { error: updErr } = await db
          .from("pricing_listing_overrides")
          .update({
            cached_ml_quote: updatedCache,
            updated_by: tenant.userId,
            updated_at: nowIso,
          })
          .eq("organization_id", tenant.organizationId)
          .eq("id", overrideRow.id);
        cachePersisted = !updErr;
      } else {
        const { error: insErr } = await db.from("pricing_listing_overrides").insert({
          organization_id: tenant.organizationId,
          canonical_listing_key: canonicalListingKey,
          platform: "mercadolivre",
          seller_id: sellerId,
          external_item_id: cleanMlb,
          external_variation_id: externalVariationId,
          cached_ml_quote: updatedCache,
          updated_by: tenant.userId,
          updated_at: nowIso,
        });
        cachePersisted = !insErr;
      }
    }

    return {
      simulatedPriceRs: priceFixed,
      listingType,
      ...quoteEntry,
      origin: "ml_live_quote_readonly",
      fromCache: false,
      cachePersisted,
      usedLocalFallback: false,
      message: "Cotação oficial obtida em tempo real na API do Mercado Livre (somente leitura).",
    };
  } catch {
    return buildLocalFallback("Falha de comunicação ao consultar API do Mercado Livre.");
  }
}
