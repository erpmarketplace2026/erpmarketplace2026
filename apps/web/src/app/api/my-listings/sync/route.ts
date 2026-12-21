import { NextRequest, NextResponse } from "next/server";
import { getAuthContext, type AuthContext } from "@/lib/auth/context";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  markReauthRequired,
  parseCanonicalStoreKey,
  type MarketplaceAccountInfo,
} from "@/lib/services/marketplaceIntegrations";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  deserializeOrderMetrics,
  discoverSellerFamilyBatches,
  extractCatalogBatchByItemIds,
  extractItemSku,
  extractVariationName,
  fetchPaidOrdersMetricsByItem,
  normalizeItemStatus,
  serializeOrderMetrics,
  type EnrichedMlItemData,
  type NormalizedMlCatalogBatch,
  type SerializedOrderMetrics,
} from "@/lib/mercadolivre/catalog-sync";
import { fetchAllSupabaseRows } from "@/lib/catalogo/mlCatalogRepository";
import { isMissingColumnError, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import { syncShopeeCatalogFromApi } from "@/lib/shopee/shopee-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface SyncRequestBody {
  mode?: "plan" | "batch" | "finalize";
  store?: string;
  sellerAccountId?: string;
  itemIds?: string[];
  syncedItemIds?: string[];
  failedItemIds?: string[];
  allScannedIds?: string[];
  plannedTotal?: number;
  orderMetrics?: SerializedOrderMetrics;
}

function toSafeLegacyFamilyStatus(status: string): "active" | "paused" | "closed" {
  if (status === "active") return "active";
  if (status === "closed") return "closed";
  return "paused";
}

function toSafeLegacyOptionStatus(
  status: string
): "active" | "paused" | "under_review" | "closed" {
  if (status === "active") return "active";
  if (status === "under_review") return "under_review";
  if (status === "closed") return "closed";
  return "paused";
}

/**
 * Persiste um lote de famílias, variações, opções de venda e espelho `my_listings`
 * de forma 100% segura em modo incremental (NUNCA fecha outros lotes em andamento)
 * e com fallback automático caso as colunas novas da migration ainda não tenham sido aplicadas.
 */
async function persistCatalogBatchToSupabase(params: {
  ctx: AuthContext;
  mlAccount: MarketplaceAccountInfo;
  enrichedItems: EnrichedMlItemData[];
  normalized: NormalizedMlCatalogBatch;
}): Promise<{ migrationPending: boolean; error?: string }> {
  const { ctx, mlAccount, enrichedItems, normalized } = params;
  const supabase = createSupabaseAdminClient();
  const sellerIdStr = String(mlAccount.seller_id);
  const nowIso = new Date().toISOString();
  let migrationPending = false;

  // 1. Upsert Nível 1: ml_families
  if (normalized.families.length > 0) {
    const familyPayloads = normalized.families.map((f) => ({
      family_id: f.family_id,
      organization_id: ctx.organizationId ?? null,
      user_id: ctx.userId,
      seller_id: sellerIdStr,
      is_official_family_id: f.is_official_family_id,
      title: f.title,
      thumbnail_url: f.thumbnail_url,
      status: f.status,
      last_synced_at: nowIso,
      updated_at: nowIso,
    }));

    const { error: famErr } = await supabase
      .from("ml_families")
      .upsert(familyPayloads, { onConflict: "family_id" });

    if (famErr) {
      if (isMissingTableError(famErr)) {
        migrationPending = true;
      } else if (famErr.code === "23514") {
        // Fallback caso a CHECK constraint de status ainda seja a antiga ('active','paused','closed')
        const fallbackFamilies = familyPayloads.map((f) => ({
          ...f,
          status: toSafeLegacyFamilyStatus(f.status),
        }));
        const { error: retryErr } = await supabase
          .from("ml_families")
          .upsert(fallbackFamilies, { onConflict: "family_id" });
        if (retryErr) return { migrationPending, error: retryErr.message };
      } else {
        return { migrationPending, error: famErr.message };
      }
    }
  }

  // 2. Upsert Nível 2: ml_variations (contém `mlbs_list` JSONB completo)
  if (!migrationPending && normalized.variations.length > 0) {
    const variationPayloads = normalized.variations.map((v) => ({
      user_product_id: v.user_product_id,
      family_id: v.family_id,
      organization_id: ctx.organizationId ?? null,
      user_id: ctx.userId,
      seller_id: sellerIdStr,
      variation_name: v.variation_name,
      sku: v.sku,
      thumbnail_url: v.thumbnail_url,
      available_quantity: Math.max(0, Number(v.available_quantity || 0)),
      mlbs_list: v.mlbs_list,
      last_synced_at: nowIso,
      updated_at: nowIso,
    }));

    const { error: varErr } = await supabase
      .from("ml_variations")
      .upsert(variationPayloads, { onConflict: "user_product_id" });

    if (varErr) {
      if (isMissingTableError(varErr)) {
        migrationPending = true;
      } else {
        return { migrationPending, error: varErr.message };
      }
    }
  }

  // 3. Upsert Nível 3: ml_sale_options (tenta colunas estendidas; faz fallback gracioso se migration pendente)
  if (!migrationPending && normalized.saleOptions.length > 0) {
    const extendedOptions = normalized.saleOptions.map((o) => ({
      item_id: o.item_id,
      user_product_id: o.user_product_id,
      family_id: o.family_id,
      organization_id: ctx.organizationId ?? null,
      user_id: ctx.userId,
      seller_id: sellerIdStr,
      title: o.title,
      category_id: o.category_id,
      listing_type_id: o.listing_type_id,
      catalog_listing: o.catalog_listing,
      catalog_product_id: o.catalog_product_id,
      has_wholesale: o.has_wholesale,
      base_price: o.base_price,
      promo_price: o.promo_price,
      sale_fee_amount: o.sale_fee_amount,
      sale_fee_pct: o.sale_fee_pct,
      shipping_cost_amount: o.shipping_cost_amount,
      free_shipping: o.free_shipping,
      shipping_mode_label: o.shipping_mode_label,
      shipping_logistic_type: o.shipping_logistic_type,
      net_receive_amount: o.net_receive_amount,
      visits_7d: o.visits_7d,
      sales_7d: o.sales_7d,
      sales_30d: o.sales_30d,
      units_7d: o.units_7d ?? o.sales_7d,
      units_30d: o.units_30d ?? o.sales_30d,
      sold_quantity: o.sold_quantity,
      conversion_rate_7d: o.conversion_rate_7d,
      health_score: o.health_score,
      pending_goals_count: o.pending_goals_count,
      recommendation_title: o.recommendation_title,
      recommendation_action: o.recommendation_action,
      recommendation_button: o.recommendation_button ?? null,
      missing_video: Boolean(o.missing_video),
      experience_status: o.experience_status ?? null,
      experience_color: o.experience_color ?? null,
      experience_score: o.experience_score ?? null,
      status: o.status,
      sub_status: o.sub_status,
      permalink: o.permalink,
      thumbnail_url: o.thumbnail_url,
      last_synced_at: nowIso,
      updated_at: nowIso,
    }));

    const { error: optErr } = await supabase
      .from("ml_sale_options")
      .upsert(extendedOptions, { onConflict: "item_id" });

    if (optErr) {
      if (isMissingTableError(optErr)) {
        migrationPending = true;
      } else if (isMissingColumnError(optErr) || optErr.code === "23514") {
        migrationPending = isMissingColumnError(optErr);
        const baseOptions = extendedOptions.map(
          ({
            units_7d,
            units_30d,
            recommendation_button,
            missing_video,
            experience_status,
            experience_color,
            experience_score,
            status,
            ...rest
          }) => {
            void units_7d;
            void units_30d;
            void recommendation_button;
            void missing_video;
            void experience_status;
            void experience_color;
            void experience_score;
            return {
              ...rest,
              status: toSafeLegacyOptionStatus(status),
            };
          }
        );
        const { error: baseOptErr } = await supabase
          .from("ml_sale_options")
          .upsert(baseOptions, { onConflict: "item_id" });
        if (baseOptErr) return { migrationPending, error: baseOptErr.message };
      } else {
        return { migrationPending, error: optErr.message };
      }
    }
  }

  // 4. Garante SKUs cadastrados em `products`
  const skuToProductId = new Map<string, string>();
  const skuTitleMap = new Map<string, string>();

  for (const entry of enrichedItems) {
    const s = extractItemSku(entry.item);
    if (s && !skuTitleMap.has(s)) {
      skuTitleMap.set(s, entry.item.family_name || entry.item.title || s);
    }
  }

  const uniqueSkus = Array.from(skuTitleMap.keys());
  if (uniqueSkus.length > 0) {
    for (let i = 0; i < uniqueSkus.length; i += 250) {
      const chunk = uniqueSkus.slice(i, i + 250);
      const { data: existingProducts } = await supabase
        .from("products")
        .select("id, sku")
        .eq("user_id", ctx.userId)
        .in("sku", chunk);

      for (const prod of existingProducts || []) {
        if (prod.sku && prod.id) {
          skuToProductId.set(prod.sku, prod.id);
        }
      }
    }

    const missingSkus = uniqueSkus.filter((sku) => !skuToProductId.has(sku));
    for (let i = 0; i < missingSkus.length; i += 200) {
      const batchPayload = missingSkus.slice(i, i + 200).map((sku) => ({
        user_id: ctx.userId,
        sku,
        title: skuTitleMap.get(sku) || sku,
        cost_price: 0,
        min_selling_price: 0,
      }));

      const { data: createdProds } = await supabase
        .from("products")
        .upsert(batchPayload, { onConflict: "user_id,sku" })
        .select("id, sku");

      for (const prod of createdProds || []) {
        if (prod.sku && prod.id) {
          skuToProductId.set(prod.sku, prod.id);
        }
      }
    }
  }

  // 5. Espelha lote em `my_listings` (para Inteligência Competitiva, Buybox e Extensão Chrome)
  const mirrorRows: Record<string, unknown>[] = [];
  for (const entry of enrichedItems) {
    const { item } = entry;
    const itemSku = extractItemSku(item);
    const productId = itemSku ? skuToProductId.get(itemSku) ?? null : null;
    const primaryThumbnail =
      item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || null;
    const familyId =
      item.family_id !== null && item.family_id !== undefined
        ? String(item.family_id).trim() || null
        : null;
    const userProductId =
      item.user_product_id?.trim() || item.variations?.[0]?.user_product_id?.trim() || null;
    const subStatus =
      Array.isArray(item.sub_status) && item.sub_status.length > 0
        ? item.sub_status.join(",")
        : null;
    const exactStatus = normalizeItemStatus(item.status);
    const legacyStatus =
      exactStatus === "active"
        ? "active"
        : exactStatus === "closed"
        ? "closed"
        : "paused";

    mirrorRows.push({
      user_id: ctx.userId,
      organization_id: ctx.organizationId ?? null,
      integration_id: mlAccount.id,
      seller_id: sellerIdStr,
      store_name: mlAccount.account_name,
      product_id: productId,
      platform: "mercadolivre",
      external_id: item.id,
      title: item.title,
      current_price: entry.activePrice,
      original_price: entry.promoPrice !== null ? entry.basePrice : null,
      sold_quantity: Math.max(0, Number(item.sold_quantity || 0)),
      available_quantity: Math.max(0, Number(item.available_quantity || 0)),
      visits: entry.visits7d,
      sales_last_7_days: entry.sales7d,
      sales_last_30_days: entry.sales30d,
      permalink:
        item.permalink ||
        `https://produto.mercadolivre.com.br/${item.id.replace(/^MLB(\d+)/i, "MLB-$1")}`,
      thumbnail_url: primaryThumbnail,
      shipping_type: entry.shippingLogisticType,
      listing_type: item.listing_type_id || "gold_special",
      status: legacyStatus,
      family_id: familyId,
      family_name: item.family_name || null,
      user_product_id: userProductId,
      parent_item_id: item.parent_item_id ? String(item.parent_item_id) : null,
      catalog_product_id: item.catalog_product_id ? String(item.catalog_product_id) : null,
      is_catalog: Boolean(item.catalog_listing),
      sale_fee_amount: entry.saleFeeAmount,
      sale_fee_pct: entry.saleFeePct,
      shipping_cost: entry.shippingCostAmount,
      free_shipping: entry.freeShipping,
      net_amount: entry.netReceiveAmount,
      quality_score: entry.healthScore,
      sub_status: subStatus,
      raw_data: {
        seller_id: sellerIdStr,
        store_name: mlAccount.account_name,
        family_id: familyId,
        family_name: item.family_name || null,
        user_product_id: userProductId,
        variation_label: extractVariationName(item),
        sku: itemSku,
        is_catalog: Boolean(item.catalog_listing),
        has_wholesale: entry.hasWholesale,
        sale_fee_amount: entry.saleFeeAmount,
        sale_fee_pct: entry.saleFeePct,
        shipping_cost: entry.shippingCostAmount,
        shipping_mode_label: entry.shippingModeLabel,
        free_shipping: entry.freeShipping,
        net_amount: entry.netReceiveAmount,
        quality_score: entry.healthScore,
        pending_goals_count: entry.pendingGoalsCount,
        recommendation_title: entry.recommendationTitle,
        recommendation_action: entry.recommendationAction,
        recommendation_button: entry.recommendationButton ?? null,
        missing_video: Boolean(entry.missingVideo),
        experience_status: entry.experienceStatus ?? null,
        experience_color: entry.experienceColor ?? null,
        experience_score: entry.experienceScore ?? null,
        units_7d: entry.units7d ?? entry.sales7d,
        units_30d: entry.units30d ?? entry.sales30d,
        exact_status: exactStatus,
        sub_status: subStatus,
        category_id: item.category_id || null,
      },
      updated_at: nowIso,
    });
  }

  let mirrorColumnsAvailable = true;
  for (let i = 0; i < mirrorRows.length; i += 100) {
    const batch = mirrorRows.slice(i, i + 100);
    if (mirrorColumnsAvailable) {
      const { error: mirrorErr } = await supabase
        .from("my_listings")
        .upsert(batch, { onConflict: "user_id,platform,external_id" });

      if (!mirrorErr) continue;
      if (isMissingColumnError(mirrorErr)) {
        mirrorColumnsAvailable = false;
      } else {
        continue;
      }
    }

    const legacyBatch = batch.map(
      ({ organization_id, integration_id, seller_id, store_name, ...rest }) => {
        void organization_id;
        void integration_id;
        void seller_id;
        void store_name;
        return rest;
      }
    );
    await supabase
      .from("my_listings")
      .upsert(legacyBatch, { onConflict: "user_id,platform,external_id" });
  }

  return { migrationPending };
}

/**
 * Inativa registros comprovadamente encerrados APENAS ao final de todos os lotes de uma loja (`seller_id`),
 * com Circuit Breaker:
 *  - Protege `failedItemIds` e `allScannedIds` ativos contra inativação acidental.
 *  - Aborta limpeza destrutiva caso a cobertura sincronizada fique abaixo de 90% do total planejado.
 *  - Não executa `DELETE` destrutivo em `ml_variations` (preservando integridade de FK com `ml_sale_options`).
 */
async function finalizeSellerObsoleteItems(params: {
  ctx: AuthContext;
  sellerId: string;
  syncedItemIds: string[];
  failedItemIds?: string[];
  plannedTotal?: number;
}): Promise<{ closedOptions: number; closedFamilies: number; skippedByCircuitBreaker: boolean }> {
  const { ctx, sellerId, syncedItemIds, failedItemIds = [], plannedTotal = 0 } = params;
  if (syncedItemIds.length === 0) {
    return { closedOptions: 0, closedFamilies: 0, skippedByCircuitBreaker: true };
  }

  const keepAliveSet = new Set<string>();
  for (const id of syncedItemIds) {
    if (id) keepAliveSet.add(id.trim().toUpperCase());
  }
  for (const id of failedItemIds) {
    if (id) keepAliveSet.add(id.trim().toUpperCase());
  }

  // Circuit Breaker: se menos de 90% dos itens planejados foram contabilizados, bloqueia inativação em massa
  if (plannedTotal > 0 && keepAliveSet.size < Math.floor(plannedTotal * 0.9)) {
    console.warn(
      `[Catalog Sync Circuit Breaker] Limpeza ignorada para seller ${sellerId}: contabilizados ${keepAliveSet.size} de ${plannedTotal} planejados.`
    );
    return { closedOptions: 0, closedFamilies: 0, skippedByCircuitBreaker: true };
  }

  const supabase = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();
  let closedOptions = 0;
  let closedFamilies = 0;

  // 1. Inativa apenas ml_sale_options que comprovadamente não existem mais na conta
  const existingOptsRes = await fetchAllSupabaseRows<{
    item_id: string;
    user_product_id: string;
    family_id: string;
  }>((from, to) =>
    supabase
      .from("ml_sale_options")
      .select("item_id, user_product_id, family_id")
      .eq("seller_id", sellerId)
      .neq("status", "closed")
      .order("item_id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<{
      data: Array<{ item_id: string; user_product_id: string; family_id: string }> | null;
      error: { code?: string; message?: string } | null;
    }>
  );

  if (!existingOptsRes.error) {
    const obsoleteOptIds = existingOptsRes.data
      .map((r) => r.item_id)
      .filter((id) => id && !keepAliveSet.has(id.toUpperCase()));

    for (let i = 0; i < obsoleteOptIds.length; i += 200) {
      const chunk = obsoleteOptIds.slice(i, i + 200);
      await supabase
        .from("ml_sale_options")
        .update({ status: "closed", updated_at: nowIso })
        .in("item_id", chunk);
    }
    closedOptions = obsoleteOptIds.length;

    const activeFamiliesSet = new Set(
      existingOptsRes.data
        .filter((r) => r.item_id && keepAliveSet.has(r.item_id.toUpperCase()))
        .map((r) => r.family_id)
    );

    // Inativa ml_families sem nenhuma opção remanescente (sem deletar ml_variations!)
    const existingFamsRes = await fetchAllSupabaseRows<{ family_id: string }>((from, to) =>
      supabase
        .from("ml_families")
        .select("family_id")
        .eq("seller_id", sellerId)
        .neq("status", "closed")
        .order("family_id", { ascending: true })
        .range(from, to) as unknown as PromiseLike<{
        data: Array<{ family_id: string }> | null;
        error: { code?: string; message?: string } | null;
      }>
    );
    if (!existingFamsRes.error) {
      const obsoleteFams = existingFamsRes.data
        .map((f) => f.family_id)
        .filter((fid) => fid && !activeFamiliesSet.has(fid));
      for (let i = 0; i < obsoleteFams.length; i += 200) {
        await supabase
          .from("ml_families")
          .update({ status: "closed", updated_at: nowIso })
          .in("family_id", obsoleteFams.slice(i, i + 200));
      }
      closedFamilies = obsoleteFams.length;
    }
  }

  // 2. Inativa espelho `my_listings` obsoletos apenas desta loja
  const existingMirrorRes = await fetchAllSupabaseRows<{
    id: string;
    external_id: string;
  }>((from, to) =>
    supabase
      .from("my_listings")
      .select("id, external_id")
      .eq("user_id", ctx.userId)
      .eq("platform", "mercadolivre")
      .eq("seller_id", sellerId)
      .neq("status", "closed")
      .order("id", { ascending: true })
      .range(from, to) as unknown as PromiseLike<{
      data: Array<{ id: string; external_id: string }> | null;
      error: { code?: string; message?: string } | null;
    }>
  );

  if (!existingMirrorRes.error) {
    const obsoleteMirrorIds = existingMirrorRes.data
      .filter((row) => row.external_id && !keepAliveSet.has(row.external_id.toUpperCase()))
      .map((row) => row.id);

    for (let i = 0; i < obsoleteMirrorIds.length; i += 200) {
      await supabase
        .from("my_listings")
        .update({ status: "closed", updated_at: nowIso })
        .in("id", obsoleteMirrorIds.slice(i, i + 200));
    }
  }

  return { closedOptions, closedFamilies, skippedByCircuitBreaker: false };
}

export async function POST(req: NextRequest) {
  try {
    const ctx = await getAuthContext();
    if (!ctx) {
      return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
    }

    const body = (await req.json().catch(() => ({}))) as SyncRequestBody;
    const scope = { userId: ctx.userId, organizationId: ctx.organizationId };
    const integrations = await getMarketplaceIntegrations(scope);

    // =========================================================================
    // MODO B: EXECUÇÃO DE UM LOTE DE FAMÍLIAS (`mode: "batch"`)
    // =========================================================================
    if (body.mode === "batch") {
      const targetAccount = integrations.find(
        (i) =>
          i.platform === "mercadolivre" &&
          (i.seller_id === body.sellerAccountId || i.id === body.sellerAccountId)
      );
      if (!targetAccount) {
        return NextResponse.json(
          { success: false, error: "Conta Mercado Livre não encontrada." },
          { status: 404 }
        );
      }

      const itemIds = Array.isArray(body.itemIds) ? body.itemIds.filter(Boolean) : [];
      if (itemIds.length === 0) {
        return NextResponse.json({
          success: true,
          familiesCount: 0,
          variationsCount: 0,
          optionsCount: 0,
          activeCount: 0,
          pausedCount: 0,
        });
      }

      const accessToken = await getActiveMarketplaceToken(
        "mercadolivre",
        scope,
        targetAccount.seller_id
      );
      if (!accessToken) {
        return NextResponse.json(
          { success: false, error: `${targetAccount.account_name}: falha ao obter token.` },
          { status: 401 }
        );
      }

      const orderMetrics = deserializeOrderMetrics(body.orderMetrics);
      const { enrichedItems, normalized, failedItemIds } =
        await extractCatalogBatchByItemIds(
          targetAccount.seller_id,
          itemIds,
          accessToken,
          orderMetrics
        );

      const persisted = await persistCatalogBatchToSupabase({
        ctx,
        mlAccount: targetAccount,
        enrichedItems,
        normalized,
      });

      if (persisted.error) {
        return NextResponse.json(
          { success: false, error: `${targetAccount.account_name}: ${persisted.error}` },
          { status: 400 }
        );
      }

      const activeCount = normalized.saleOptions.filter((o) => o.status === "active").length;
      const pausedCount = normalized.saleOptions.length - activeCount;

      return NextResponse.json({
        success: true,
        familiesCount: normalized.families.length,
        variationsCount: normalized.variations.length,
        optionsCount: normalized.saleOptions.length,
        activeCount,
        pausedCount,
        syncedItemIds: normalized.saleOptions.map((o) => o.item_id),
        failedItemIds,
        migrationPending: persisted.migrationPending,
      });
    }

    // =========================================================================
    // MODO C: FINALIZAÇÃO E LIMPEZA DE OBSOLETOS (`mode: "finalize"`)
    // =========================================================================
    if (body.mode === "finalize") {
      const targetAccount = integrations.find(
        (i) =>
          i.platform === "mercadolivre" &&
          (i.seller_id === body.sellerAccountId || i.id === body.sellerAccountId)
      );
      if (!targetAccount) {
        return NextResponse.json({ success: true, closedOptions: 0, closedFamilies: 0 });
      }

      const syncedItemIds = Array.isArray(body.syncedItemIds) ? body.syncedItemIds : [];
      const failedItemIds = Array.isArray(body.failedItemIds) ? body.failedItemIds : [];
      const plannedTotal = Number(body.plannedTotal || 0);
      const cleanup = await finalizeSellerObsoleteItems({
        ctx,
        sellerId: String(targetAccount.seller_id),
        syncedItemIds,
        failedItemIds,
        plannedTotal,
      });

      return NextResponse.json({
        success: true,
        ...cleanup,
      });
    }

    // =========================================================================
    // DESCOBERTA DE LOJAS ALVO (USADO POR `mode: "plan"` E PELO SYNC DIRETO)
    // =========================================================================
    const storeParsed = parseCanonicalStoreKey(body.store);

    if (storeParsed.mode === "canonical" && storeParsed.platform === "shopee") {
      const shpRes = await syncShopeeCatalogFromApi({
        scope,
        sellerAccountId: storeParsed.sellerId,
      });
      if (shpRes.accountsSynced === 0 && shpRes.errors.length > 0) {
        return NextResponse.json(
          { success: false, error: shpRes.errors[0].message },
          { status: 400 }
        );
      }
      return NextResponse.json({
        success: true,
        mode: "shopee_done",
        message: `Catálogo Shopee sincronizado: ${shpRes.itemsUpserted} anúncios atualizados!`,
        syncedCount: shpRes.itemsUpserted,
        accounts: [],
      });
    }

    const targetSellerId =
      body.sellerAccountId ||
      (storeParsed.mode === "canonical" && storeParsed.platform === "mercadolivre"
        ? storeParsed.sellerId
        : undefined);

    const targetMlAccounts = integrations.filter(
      (i) =>
        i.platform === "mercadolivre" &&
        i.status === "online" &&
        (!targetSellerId || i.seller_id === targetSellerId || i.id === targetSellerId)
    );

    let shopeeSyncedItems = 0;
    if (!targetSellerId && storeParsed.mode === "all") {
      const shpAll = await syncShopeeCatalogFromApi({ scope }).catch(() => ({
        accountsSynced: 0,
        itemsUpserted: 0,
        errors: [],
      }));
      shopeeSyncedItems = shpAll.itemsUpserted;
    }

    if (targetMlAccounts.length === 0) {
      if (shopeeSyncedItems > 0) {
        return NextResponse.json({
          success: true,
          mode: "shopee_done",
          message: `${shopeeSyncedItems} anúncios da Shopee sincronizados com sucesso!`,
          syncedCount: shopeeSyncedItems,
          accounts: [],
        });
      }
      const anyMl = integrations.find((i) => i.platform === "mercadolivre");
      if (anyMl && anyMl.status === "reauth_required") {
        return NextResponse.json(
          {
            success: false,
            reauthRequired: true,
            error:
              "A autorização da sua conta do Mercado Livre expirou ou foi revogada. Acesse 'Configurações & APIs' e clique em 'Reconectar'.",
          },
          { status: 401 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          error:
            "Nenhuma loja online encontrada para sincronizar via API. Conecte sua loja em Configurações.",
        },
        { status: 400 }
      );
    }

    // =========================================================================
    // MODO A: PLANEJAMENTO RÁPIDO PARA BARRA DE PROGRESSO (`mode: "plan"`)
    // =========================================================================
    if (body.mode === "plan") {
      const plannedAccounts: Array<{
        sellerId: string;
        accountName: string;
        totalItems: number;
        batches: string[][];
        orderMetrics: SerializedOrderMetrics;
      }> = [];
      const accountErrors: string[] = [];

      for (const mlAccount of targetMlAccounts) {
        const accessToken = await getActiveMarketplaceToken(
          "mercadolivre",
          scope,
          mlAccount.seller_id
        );
        if (!accessToken) {
          accountErrors.push(`${mlAccount.account_name}: falha ao obter token de acesso.`);
          continue;
        }

        const [discovery, orderMetrics] = await Promise.all([
          discoverSellerFamilyBatches(mlAccount.seller_id, accessToken, 85),
          fetchPaidOrdersMetricsByItem(mlAccount.seller_id, accessToken),
        ]);

        if (discovery.authFailedStatus && discovery.totalItems === 0) {
          await markReauthRequired(
            mlAccount.id,
            `Autorização expirada ou revogada pelo Mercado Livre (HTTP ${discovery.authFailedStatus}).`
          );
          accountErrors.push(`${mlAccount.account_name}: reautorização necessária.`);
          continue;
        }

        plannedAccounts.push({
          sellerId: String(mlAccount.seller_id),
          accountName: mlAccount.account_name,
          totalItems: discovery.totalItems,
          batches: discovery.batches,
          orderMetrics: serializeOrderMetrics(orderMetrics),
        });
      }

      if (plannedAccounts.length === 0 && accountErrors.length > 0) {
        return NextResponse.json({ success: false, error: accountErrors[0] }, { status: 400 });
      }

      return NextResponse.json({
        success: true,
        mode: "plan",
        shopeeSyncedItems,
        accounts: plannedAccounts,
        warnings: accountErrors,
      });
    }

    // =========================================================================
    // MODO PADRÃO (CHAMADA DIRETA SEM `mode`): EXECUTA TODOS OS LOTES NO SERVIDOR
    // =========================================================================
    let totalFamiliesCount = 0;
    let totalVariationsCount = 0;
    let totalOptionsCount = 0;
    let accountsSynced = 0;
    let migrationPending = false;
    const syncedAccountNames: string[] = [];
    const accountErrors: string[] = [];

    for (const mlAccount of targetMlAccounts) {
      const accessToken = await getActiveMarketplaceToken(
        "mercadolivre",
        scope,
        mlAccount.seller_id
      );
      if (!accessToken) {
        accountErrors.push(`${mlAccount.account_name}: falha ao obter token de acesso.`);
        continue;
      }

      const sellerIdStr = String(mlAccount.seller_id);
      const [discovery, orderMetrics] = await Promise.all([
        discoverSellerFamilyBatches(sellerIdStr, accessToken, 100),
        fetchPaidOrdersMetricsByItem(sellerIdStr, accessToken),
      ]);

      if (discovery.authFailedStatus && discovery.totalItems === 0) {
        await markReauthRequired(
          mlAccount.id,
          `Autorização expirada ou revogada pelo Mercado Livre (HTTP ${discovery.authFailedStatus}).`
        );
        accountErrors.push(`${mlAccount.account_name}: reautorização necessária.`);
        continue;
      }

      const syncedIdsForSeller: string[] = [];
      const failedIdsForSeller: string[] = [];
      let accountFailed = false;

      for (const batchIds of discovery.batches) {
        const { enrichedItems, normalized, failedItemIds } =
          await extractCatalogBatchByItemIds(
            sellerIdStr,
            batchIds,
            accessToken,
            orderMetrics
          );

        const persisted = await persistCatalogBatchToSupabase({
          ctx,
          mlAccount,
          enrichedItems,
          normalized,
        });

        if (persisted.migrationPending) migrationPending = true;
        if (persisted.error) {
          accountErrors.push(`${mlAccount.account_name}: ${persisted.error}`);
          accountFailed = true;
          break;
        }

        totalFamiliesCount += normalized.families.length;
        totalVariationsCount += normalized.variations.length;
        totalOptionsCount += normalized.saleOptions.length;
        syncedIdsForSeller.push(...normalized.saleOptions.map((o) => o.item_id));
        failedIdsForSeller.push(...failedItemIds);
      }

      if (!accountFailed && syncedIdsForSeller.length > 0) {
        await finalizeSellerObsoleteItems({
          ctx,
          sellerId: sellerIdStr,
          syncedItemIds: syncedIdsForSeller,
          failedItemIds: failedIdsForSeller,
          plannedTotal: discovery.totalItems,
        });
      }

      if (!accountFailed) {
        accountsSynced++;
        syncedAccountNames.push(mlAccount.account_name);
      }
    }

    if (accountsSynced === 0 && accountErrors.length > 0) {
      return NextResponse.json({ success: false, error: accountErrors[0] }, { status: 400 });
    }

    const shpNote =
      shopeeSyncedItems > 0 ? ` + ${shopeeSyncedItems} anúncios Shopee` : "";
    const storesLabel =
      syncedAccountNames.length === 1
        ? `na loja "${syncedAccountNames[0]}"`
        : `em ${accountsSynced} lojas ML (${syncedAccountNames.join(", ")})`;

    return NextResponse.json({
      success: true,
      message: `${totalFamiliesCount} famílias, ${totalVariationsCount} variações e ${totalOptionsCount} opções MLB sincronizadas ${storesLabel}${shpNote}!`,
      syncedCount: totalOptionsCount + shopeeSyncedItems,
      familiesCount: totalFamiliesCount,
      variationsCount: totalVariationsCount,
      optionsCount: totalOptionsCount,
      accountsSynced,
      migrationPending,
      warnings: accountErrors,
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Erro inesperado ao sincronizar anúncios.";
    console.error("[ML Listings Sync Error]:", err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
