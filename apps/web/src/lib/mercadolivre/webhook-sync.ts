/**
 * Sincronização Unitária em Tempo Real para Webhooks do Mercado Livre (100% Read-Only HTTP GET).
 * Otimizada para execução sub-segundo em Vercel Hobby (Free) e consumo mínimo no Supabase Free.
 */

import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  buildCanonicalStoreKey,
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  type IntegrationScope,
  type MarketplaceAccountInfo,
} from "@/lib/services/marketplaceIntegrations";
import {
  applyPackShippingProration,
  extractSingleOrder,
  fetchItemThumbnailsMap,
  isLegacyManualNoonTimestamp,
  mlReadOnlyGet,
  type CachedShipmentFinancials,
  type ExtractedOrderDraft,
  type RawShipmentDetail,
} from "@/lib/mercadolivre/sales-sync";
import { isMissingColumnError } from "@/lib/mercadolivre/tenant-scope";
import { loadErpWorkspaceData } from "@/lib/erp/erp-repository";
import type { ErpListingLink } from "@/types/erp-products";
import type { ProductCostTemplate } from "@/types/ml-sales";

const ML_API_BASE = "https://api.mercadolibre.com";
const MAX_PACK_SIBLINGS = 8;

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function mapMlListingStatus(rawStatus?: string | null): "active" | "paused" | "closed" {
  if (rawStatus === "active") return "active";
  if (rawStatus === "paused" || rawStatus === "under_review") return "paused";
  return "closed";
}

interface ResolvedSellerContext {
  scope: IntegrationScope;
  account: MarketplaceAccountInfo;
  tokenRef: { current: string };
}

async function resolveActiveMlSellerContext(
  sellerId: string
): Promise<ResolvedSellerContext | null> {
  const admin = createSupabaseAdminClient();
  const { data: row } = await admin
    .from("marketplace_integrations")
    .select(
      "id, user_id, organization_id, platform, account_name, seller_id, is_active, status, created_at, token_expires_at, metadata"
    )
    .eq("platform", "mercadolivre")
    .eq("seller_id", sellerId)
    .eq("is_active", true)
    .neq("status", "reauth_required")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!row || !row.user_id) return null;

  const scope: IntegrationScope = {
    userId: String(row.user_id),
    organizationId: row.organization_id ? String(row.organization_id) : null,
  };

  const tenantAccounts = await getMarketplaceIntegrations(scope);
  const matchedAcc = tenantAccounts.find(
    (a) => a.platform === "mercadolivre" && a.seller_id === String(row.seller_id)
  );

  const account: MarketplaceAccountInfo = matchedAcc ?? {
    id: String(row.id),
    platform: "mercadolivre",
    store_key: buildCanonicalStoreKey("mercadolivre", String(row.seller_id)),
    account_name: String(row.account_name || `ML ${sellerId}`),
    seller_id: String(row.seller_id),
    is_active: Boolean(row.is_active),
    connected_at: String(row.created_at),
    token_expires_at: row.token_expires_at ? String(row.token_expires_at) : null,
    default_tax_pct: null,
    default_seller_id: null,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    status: "online",
  };

  const token = await getActiveMarketplaceToken("mercadolivre", scope, account.seller_id);
  if (!token) return null;

  return {
    scope,
    account,
    tokenRef: { current: token },
  };
}

interface LiveItemStockBody {
  id?: string;
  available_quantity?: number;
  sold_quantity?: number;
  status?: string;
  variations?: Array<{
    id?: number | string;
    available_quantity?: number;
    sold_quantity?: number;
  }>;
}

/**
 * Atualiza `available_quantity`, `sold_quantity`, `status` e estoque de variações em `my_listings`
 * usando apenas 1 requisição Read-Only `GET /items?ids=...`.
 */
export async function syncListingsStockInCatalog(params: {
  mlbIds: string[];
  userId: string;
  account: MarketplaceAccountInfo;
  tokenRef: { current: string };
}): Promise<number> {
  const uniqueIds = Array.from(
    new Set(params.mlbIds.map((id) => id.trim().toUpperCase()).filter(Boolean))
  );
  if (uniqueIds.length === 0 || !params.userId) return 0;

  const admin = createSupabaseAdminClient();
  const { data: localListings } = await admin
    .from("my_listings")
    .select("id, external_id, variations")
    .eq("user_id", params.userId)
    .eq("platform", "mercadolivre")
    .in("external_id", uniqueIds);

  if (!localListings || localListings.length === 0) return 0;

  const localByMlb = new Map<
    string,
    Array<{ id: string; variations: Array<Record<string, unknown>> }>
  >();

  for (const row of localListings) {
    if (!row.external_id) continue;
    const key = String(row.external_id).toUpperCase();
    const list = localByMlb.get(key) ?? [];
    list.push({
      id: String(row.id),
      variations: Array.isArray(row.variations)
        ? (row.variations as Array<Record<string, unknown>>)
        : [],
    });
    localByMlb.set(key, list);
  }

  const matchedMlbIds = Array.from(localByMlb.keys());
  let updatedCount = 0;

  for (let i = 0; i < matchedMlbIds.length; i += 20) {
    const batch = matchedMlbIds.slice(i, i + 20);
    const url = `${ML_API_BASE}/items?ids=${batch.join(",")}&attributes=id,available_quantity,sold_quantity,status,variations`;
    const res = await mlReadOnlyGet<Array<{ code?: number; body?: LiveItemStockBody }>>(
      url,
      params.account,
      params.tokenRef
    );

    const resolvedEntries: Array<{ code?: number; body?: LiveItemStockBody }> = [];
    if (res.ok && Array.isArray(res.data)) {
      resolvedEntries.push(...res.data);
    } else {
      // Fallback individual caso `/items?ids=` retorne HTTP 403 ResourceDeprecated
      for (const singleMlb of batch) {
        const singleRes = await mlReadOnlyGet<LiveItemStockBody>(
          `${ML_API_BASE}/items/${encodeURIComponent(singleMlb)}?attributes=id,available_quantity,sold_quantity,status,variations`,
          params.account,
          params.tokenRef
        );
        if (singleRes.ok && singleRes.data?.id) {
          resolvedEntries.push({ code: 200, body: singleRes.data });
        }
      }
    }

    if (resolvedEntries.length === 0) continue;

    for (const entry of resolvedEntries) {
      const body = entry?.body;
      if (entry?.code !== 200 || !body?.id) continue;
      const mlbKey = body.id.toUpperCase();
      const targetRows = localByMlb.get(mlbKey) ?? [];

      const liveVarMap = new Map<string, { avail: number; sold: number }>();
      if (Array.isArray(body.variations)) {
        for (const v of body.variations) {
          if (v?.id != null) {
            liveVarMap.set(String(v.id), {
              avail: Math.max(0, Number(v.available_quantity ?? 0)),
              sold: Math.max(0, Number(v.sold_quantity ?? 0)),
            });
          }
        }
      }

      for (const localRow of targetRows) {
        const updatePayload: Record<string, unknown> = {
          available_quantity: Math.max(0, Number(body.available_quantity ?? 0)),
          sold_quantity: Math.max(0, Number(body.sold_quantity ?? 0)),
          status: mapMlListingStatus(body.status),
        };

        if (localRow.variations.length > 0 && liveVarMap.size > 0) {
          updatePayload.variations = localRow.variations.map((existingVar) => {
            const live = liveVarMap.get(String(existingVar.id ?? ""));
            if (!live) return existingVar;
            return {
              ...existingVar,
              available_quantity: live.avail,
              sold_quantity: live.sold,
            };
          });
        }

        const { error } = await admin
          .from("my_listings")
          .update(updatePayload)
          .eq("id", localRow.id);

        if (!error) updatedCount += 1;
      }

      // Mantém também a hierarquia de 3 níveis (`ml_sale_options` + `ml_variations`) sincronizada em tempo real
      const liveAvail = Math.max(0, Number(body.available_quantity ?? 0));
      const liveSold = Math.max(0, Number(body.sold_quantity ?? 0));
      const liveStatus = mapMlListingStatus(body.status);
      const { data: optRow } = await admin
        .from("ml_sale_options")
        .update({ sold_quantity: liveSold, status: liveStatus })
        .eq("item_id", mlbKey)
        .select("user_product_id")
        .maybeSingle();

      if (optRow?.user_product_id) {
        await admin
          .from("ml_variations")
          .update({ available_quantity: liveAvail })
          .eq("user_product_id", String(optRow.user_product_id));
      }
    }
  }

  return updatedCount;
}

async function upsertDraftsPreservingManualFields(params: {
  scope: IntegrationScope;
  account?: MarketplaceAccountInfo;
  drafts: ExtractedOrderDraft[];
}): Promise<number> {
  const { scope, account, drafts } = params;
  if (drafts.length === 0) return 0;

  const admin = createSupabaseAdminClient();
  const distinctMlbs = Array.from(new Set(drafts.map((d) => d.mlb_id)));
  const draftOrderIds = drafts.map((d) => d.ml_order_id);

  let templatesQuery = admin
    .from("product_cost_templates")
    .select("*")
    .in("mlb_id", distinctMlbs);

  templatesQuery = scope.organizationId
    ? templatesQuery.eq("organization_id", scope.organizationId)
    : templatesQuery.eq("user_id", scope.userId);

  const [{ data: templateRows }, snapshotSelectRes, erpWorkspace] = await Promise.all([
    templatesQuery,
    admin
      .from("ml_sales_orders")
      .select(
        "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, cost_snapshot_locked, cost_snapshot_locked_at, cost_snapshot_source, cost_lot_summary, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink, shipped_at, api_shipped_at, shipped_at_manual, delivered_at, logistic_type"
      )
      .in("ml_order_id", draftOrderIds),
    loadErpWorkspaceData({
      userId: scope.userId,
      organizationId: scope.organizationId ?? null,
    }).catch(() => null),
  ]);

  let existingRows: Array<Record<string, unknown>> = [];
  let shippingColumnsAvailable = true;
  let manualShippingColumnsAvailable = true;
  let costSnapshotColumnsAvailable = true;

  if (snapshotSelectRes.error && isMissingColumnError(snapshotSelectRes.error)) {
    costSnapshotColumnsAvailable = false;
    const fullSelectRes = await admin
      .from("ml_sales_orders")
      .select(
        "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink, shipped_at, api_shipped_at, shipped_at_manual, delivered_at, logistic_type"
      )
      .in("ml_order_id", draftOrderIds);

    if (fullSelectRes.error && isMissingColumnError(fullSelectRes.error)) {
      manualShippingColumnsAvailable = false;
      const midSelectRes = await admin
        .from("ml_sales_orders")
        .select(
          "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink, shipped_at, delivered_at, logistic_type"
        )
        .in("ml_order_id", draftOrderIds);

      if (midSelectRes.error && isMissingColumnError(midSelectRes.error)) {
        shippingColumnsAvailable = false;
        const legacySelectRes = await admin
          .from("ml_sales_orders")
          .select(
            "ml_order_id, assigned_seller_id, verified_at, costs_manually_edited, tax_pct, cost_material, cost_packaging, cost_logistics, cost_printing, cost_accessories_kit, product_thumbnail, permalink"
          )
          .in("ml_order_id", draftOrderIds);

        if (legacySelectRes.error) {
          throw new Error(`Erro ao consultar ml_sales_orders: ${legacySelectRes.error.message}`);
        }
        existingRows = (legacySelectRes.data ?? []) as Array<Record<string, unknown>>;
      } else if (midSelectRes.error) {
        throw new Error(`Erro ao consultar ml_sales_orders: ${midSelectRes.error.message}`);
      } else {
        existingRows = (midSelectRes.data ?? []) as Array<Record<string, unknown>>;
      }
    } else if (fullSelectRes.error) {
      throw new Error(`Erro ao consultar ml_sales_orders: ${fullSelectRes.error.message}`);
    } else {
      existingRows = (fullSelectRes.data ?? []) as Array<Record<string, unknown>>;
    }
  } else if (snapshotSelectRes.error) {
    throw new Error(`Erro ao consultar ml_sales_orders: ${snapshotSelectRes.error.message}`);
  } else {
    existingRows = (snapshotSelectRes.data ?? []) as Array<Record<string, unknown>>;
  }

  const templatesByMlb = new Map<string, ProductCostTemplate>();
  for (const tpl of (templateRows ?? []) as ProductCostTemplate[]) {
    templatesByMlb.set(tpl.mlb_id.toUpperCase(), tpl);
  }

  const erpLinkByMlb = new Map<string, ErpListingLink>();
  const erpRollById = new Map((erpWorkspace?.rolls ?? []).map((r) => [r.id, r]));
  for (const link of erpWorkspace?.links ?? []) {
    if (link.platform === "mercadolivre" && link.product) {
      erpLinkByMlb.set(link.external_listing_id.toUpperCase(), link);
    }
  }

  const existingMap = new Map<number, Record<string, unknown>>();
  for (const row of existingRows) {
    existingMap.set(Number(row.ml_order_id), row);
  }

  const syncNowIso = new Date().toISOString();

  const upsertPayloads = drafts.map((d) => {
    const existing = existingMap.get(d.ml_order_id);
    const tpl = templatesByMlb.get(d.mlb_id);
    const erpLink = erpLinkByMlb.get(d.mlb_id);
    const erpProduct = erpLink?.product ?? null;
    const linkQtyPerSale = Number(erpLink?.quantity_per_sale || 1);
    const erpUnits = Math.max(1, Number(d.quantity || 1)) * linkQtyPerSale;
    const erpBreakdown = erpProduct?.computed_cost_breakdown ?? null;

    const existingAssignedSeller =
      existing && existing.assigned_seller_id ? String(existing.assigned_seller_id) : null;
    const resolvedSellerId =
      existingAssignedSeller ??
      (tpl?.default_seller_id || account?.default_seller_id || null);
    const preserveManualCosts = Boolean(existing?.costs_manually_edited);

    // PROTEÇÃO DE CUSTO HISTÓRICO PEPS NO WEBHOOK:
    // Jamais sobrescreve custos já congelados quando chega evento tardio de envio/entrega!
    const existingHasLockedSnapshot =
      Boolean(existing?.cost_snapshot_locked) ||
      (Boolean(existing) &&
        (Number(existing?.cost_material ?? 0) > 0 ||
          Number(existing?.cost_packaging ?? 0) > 0 ||
          Number(existing?.cost_accessories_kit ?? 0) > 0));
    const preserveExistingCosts = preserveManualCosts || existingHasLockedSnapshot;

    const storeDefaultTax =
      account?.default_tax_pct !== null && account?.default_tax_pct !== undefined
        ? Number(account.default_tax_pct)
        : null;

    const taxPct = preserveExistingCosts
      ? Number(existing?.tax_pct ?? 0)
      : tpl
      ? Number(tpl.default_tax_pct)
      : storeDefaultTax ?? Number(existing?.tax_pct ?? 0);

    const costMaterial = preserveExistingCosts
      ? Number(existing?.cost_material ?? 0)
      : erpBreakdown
      ? round2(erpBreakdown.material_cost * erpUnits)
      : tpl
      ? round2(Number(tpl.material_cost) * d.quantity)
      : Number(existing?.cost_material ?? 0);

    const costPackaging = preserveExistingCosts
      ? Number(existing?.cost_packaging ?? 0)
      : erpBreakdown
      ? round2(erpBreakdown.packaging_cost * linkQtyPerSale)
      : tpl
      ? round2(Number(tpl.packaging_cost))
      : Number(existing?.cost_packaging ?? 0);

    const costLogistics = preserveExistingCosts
      ? Number(existing?.cost_logistics ?? 0)
      : erpBreakdown
      ? round2(erpBreakdown.logistics_cost * linkQtyPerSale)
      : tpl
      ? round2(Number(tpl.logistics_cost))
      : Number(existing?.cost_logistics ?? 0);

    const costPrinting = preserveExistingCosts
      ? Number(existing?.cost_printing ?? 0)
      : erpBreakdown
      ? round2(erpBreakdown.printing_cost * linkQtyPerSale)
      : tpl
      ? round2(Number(tpl.printing_cost))
      : Number(existing?.cost_printing ?? 0);

    const costAccessoriesKit = preserveExistingCosts
      ? Number(existing?.cost_accessories_kit ?? 0)
      : erpBreakdown
      ? round2(erpBreakdown.accessories_kit_cost * erpUnits)
      : tpl
      ? round2(Number(tpl.accessories_kit_cost) * d.quantity)
      : Number(existing?.cost_accessories_kit ?? 0);

    const hasAssignedCostNow =
      costMaterial > 0 ||
      costPackaging > 0 ||
      costLogistics > 0 ||
      costPrinting > 0 ||
      costAccessoriesKit > 0;

    const initialLotSummary =
      !preserveExistingCosts && erpProduct && erpProduct.roll_consumptions.length > 0
        ? erpProduct.roll_consumptions.map((rc) => {
            const rollRef = erpRollById.get(rc.roll_id);
            const activeLot = rollRef?.active_lot ?? null;
            const meters = Number((rc.linear_meters * erpUnits).toFixed(6));
            const area = Number((rc.area_m2 * erpUnits).toFixed(6));
            const unitCost = Number(
              activeLot?.cost_per_linear_meter ?? rc.cost_per_linear_meter ?? 0
            );
            return {
              lot_id: activeLot?.id ?? null,
              lot_code: activeLot?.lot_code ?? rollRef?.lot_number ?? "VIGENTE",
              roll_id: rc.roll_id,
              roll_code: rc.roll_code,
              supplier_id: activeLot?.supplier_id ?? rollRef?.supplier_id ?? null,
              supplier_name: activeLot?.supplier_name ?? rollRef?.supplier ?? null,
              meters,
              area_m2: area,
              unit_cost_per_meter: unitCost,
              total_cost: round2(meters * unitCost),
            };
          })
        : null;

    const basePayload: Record<string, unknown> = {
      organization_id: scope.organizationId,
      user_id: scope.userId,
      ml_order_id: d.ml_order_id,
      ml_pack_id: d.ml_pack_id,
      ml_shipment_id: d.ml_shipment_id,
      ml_seller_id: d.ml_seller_id,
      store_name: d.store_name,
      order_date: d.order_date,
      shipping_deadline: d.shipping_deadline,
      status: d.status,
      cancellation_reason: d.cancellation_reason,
      mlb_id: d.mlb_id,
      sku: d.sku ?? tpl?.sku ?? null,
      product_title: d.product_title,
      product_thumbnail:
        d.product_thumbnail ??
        (existing?.product_thumbnail ? String(existing.product_thumbnail) : null),
      permalink:
        d.permalink ??
        (existing?.permalink
          ? String(existing.permalink)
          : `https://produto.mercadolivre.com.br/${d.mlb_id.replace(/^MLB(\d+)/i, "MLB-$1")}`),
      quantity: d.quantity,
      buyer_name: d.buyer_name,
      buyer_document: d.buyer_document,
      is_business_buyer: d.is_business_buyer,
      assigned_seller_id: resolvedSellerId,
      verified_at: existing?.verified_at ? String(existing.verified_at) : null,
      costs_manually_edited: preserveManualCosts,
      gross_sale_amount: d.gross_sale_amount,
      ml_commission_pct: d.ml_commission_pct,
      ml_commission_amount: d.ml_commission_amount,
      ml_shipping_cost: d.ml_shipping_cost,
      ml_promo_rebate: d.ml_promo_rebate,
      mp_net_released: d.mp_net_released,
      mp_release_date: d.mp_release_date,
      mp_release_status: d.mp_release_status,
      tax_pct: taxPct,
      cost_material: costMaterial,
      cost_packaging: costPackaging,
      cost_logistics: costLogistics,
      cost_printing: costPrinting,
      cost_accessories_kit: costAccessoriesKit,
    };

    if (costSnapshotColumnsAvailable) {
      const shouldLock = preserveExistingCosts || hasAssignedCostNow;
      basePayload.cost_snapshot_locked = shouldLock;
      basePayload.cost_snapshot_locked_at = existing?.cost_snapshot_locked_at
        ? String(existing.cost_snapshot_locked_at)
        : shouldLock
        ? syncNowIso
        : null;
      basePayload.cost_snapshot_source = existing?.cost_snapshot_source
        ? String(existing.cost_snapshot_source)
        : preserveManualCosts
        ? "manual"
        : erpBreakdown && hasAssignedCostNow
        ? "webhook_erp_lot_snapshot"
        : hasAssignedCostNow
        ? "webhook_template_snapshot"
        : null;
      if (existing?.cost_lot_summary !== undefined && preserveExistingCosts) {
        basePayload.cost_lot_summary = existing.cost_lot_summary;
      } else if (initialLotSummary) {
        basePayload.cost_lot_summary = initialLotSummary;
      }
    }

    if (shippingColumnsAvailable) {
      const existingShippedStr = existing?.shipped_at ? String(existing.shipped_at) : null;
      const isManualShipped = manualShippingColumnsAvailable
        ? Boolean(existing?.shipped_at_manual)
        : isLegacyManualNoonTimestamp(existingShippedStr);
      const apiResolvedShipped =
        d.shipped_at ??
        (existing?.api_shipped_at ? String(existing.api_shipped_at) : null);

      basePayload.shipped_at = isManualShipped
        ? existingShippedStr ?? apiResolvedShipped
        : d.shipped_at ?? existingShippedStr;

      if (manualShippingColumnsAvailable) {
        basePayload.shipped_at_manual = isManualShipped;
        basePayload.api_shipped_at = apiResolvedShipped;
      }

      basePayload.delivered_at =
        d.delivered_at ?? (existing?.delivered_at ? String(existing.delivered_at) : null);
      basePayload.logistic_type =
        d.logistic_type ?? (existing?.logistic_type ? String(existing.logistic_type) : null);
    }

    return basePayload;
  });

  const { error: upsertErr } = await admin
    .from("ml_sales_orders")
    .upsert(upsertPayloads, { onConflict: "ml_order_id" });

  if (upsertErr) {
    throw new Error(`Falha ao salvar pedido via webhook no Supabase: ${upsertErr.message}`);
  }

  return upsertPayloads.length;
}

export interface WebhookSyncOutcome {
  synced: boolean;
  reason?: string;
  ordersUpserted: number;
  listingsUpdated: number;
}

/**
 * Sincroniza em modo Read-Only (`GET`) um pedido individual notificado pelo Webhook do ML,
 * incluindo irmãos de carrinho (`pack_id`) e atualização de estoque do anúncio em `my_listings`.
 */
export async function syncMercadoLivreSingleOrderBySeller(params: {
  sellerId: string;
  orderId: number;
}): Promise<WebhookSyncOutcome> {
  const ctx = await resolveActiveMlSellerContext(params.sellerId);
  if (!ctx) {
    return {
      synced: false,
      reason: "seller_not_connected",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }

  const shipmentCache = new Map<number, CachedShipmentFinancials>();

  const primaryDraft = await extractSingleOrder(
    params.orderId,
    ctx.account,
    ctx.tokenRef,
    shipmentCache
  );

  if (!primaryDraft) {
    return {
      synced: false,
      reason: "order_not_found",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }

  const drafts: ExtractedOrderDraft[] = [primaryDraft];

  // Se o pedido fizer parte de um carrinho (pack_id), busca irmãos para manter rateio de frete exato
  if (primaryDraft.ml_pack_id) {
    const packRes = await mlReadOnlyGet<{ orders?: Array<{ id?: number }> }>(
      `${ML_API_BASE}/packs/${primaryDraft.ml_pack_id}`,
      ctx.account,
      ctx.tokenRef
    );
    const siblingIds = (packRes.data?.orders ?? [])
      .map((o) => Number(o?.id))
      .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== params.orderId)
      .slice(0, MAX_PACK_SIBLINGS);

    if (siblingIds.length > 0) {
      const siblingDrafts = await Promise.all(
        siblingIds.map((id) =>
          extractSingleOrder(id, ctx.account, ctx.tokenRef, shipmentCache)
        )
      );
      for (const sd of siblingDrafts) {
        if (sd) drafts.push(sd);
      }
    }
  }

  applyPackShippingProration(drafts);

  const distinctMlbs = Array.from(new Set(drafts.map((d) => d.mlb_id)));

  const [thumbMap, listingsUpdated] = await Promise.all([
    fetchItemThumbnailsMap(distinctMlbs, ctx.account, ctx.tokenRef),
    syncListingsStockInCatalog({
      mlbIds: distinctMlbs,
      userId: ctx.scope.userId,
      account: ctx.account,
      tokenRef: ctx.tokenRef,
    }),
  ]);

  for (const d of drafts) {
    const meta = thumbMap.get(d.mlb_id);
    if (meta) {
      d.product_thumbnail = meta.thumbnail;
      d.permalink = meta.permalink;
    }
  }

  const ordersUpserted = await upsertDraftsPreservingManualFields({
    scope: ctx.scope,
    account: ctx.account,
    drafts,
  });

  return {
    synced: true,
    ordersUpserted,
    listingsUpdated,
  };
}

/**
 * Sincroniza mudança de status logístico (`shipped`, `delivered`, `returned`) a partir de um `shipment_id`.
 */
export async function syncMercadoLivreOrderByShipment(params: {
  sellerId: string;
  shipmentId: number;
}): Promise<WebhookSyncOutcome> {
  const admin = createSupabaseAdminClient();
  const { data: existingOrder } = await admin
    .from("ml_sales_orders")
    .select("ml_order_id")
    .eq("ml_shipment_id", params.shipmentId)
    .eq("ml_seller_id", params.sellerId)
    .limit(1)
    .maybeSingle();

  if (existingOrder?.ml_order_id) {
    return syncMercadoLivreSingleOrderBySeller({
      sellerId: params.sellerId,
      orderId: Number(existingOrder.ml_order_id),
    });
  }

  const ctx = await resolveActiveMlSellerContext(params.sellerId);
  if (!ctx) {
    return {
      synced: false,
      reason: "seller_not_connected",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }

  const shipRes = await mlReadOnlyGet<RawShipmentDetail>(
    `${ML_API_BASE}/shipments/${params.shipmentId}`,
    ctx.account,
    ctx.tokenRef,
    { "x-format-new": "true" }
  );

  let orderId = Number(shipRes.data?.order_id ?? 0);
  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    // Em `x-format-new: true`, `order_id` foi removido de `/shipments/{id}` e movido para `/shipments/{id}/items`
    const itemsRes = await mlReadOnlyGet<Array<{ order_id?: number | string }>>(
      `${ML_API_BASE}/shipments/${params.shipmentId}/items`,
      ctx.account,
      ctx.tokenRef,
      { "x-format-new": "true" }
    );
    if (itemsRes.ok && Array.isArray(itemsRes.data) && itemsRes.data[0]?.order_id != null) {
      orderId = Number(itemsRes.data[0].order_id);
    }
  }

  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return {
      synced: false,
      reason: "shipment_without_order",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }

  return syncMercadoLivreSingleOrderBySeller({
    sellerId: params.sellerId,
    orderId,
  });
}

const ITEM_WEBHOOK_COOLDOWN_MS = 3 * 60 * 1000; // 3 min anti-rajada por MLB
const recentItemWebhookSync = new Map<string, number>();

/**
 * Sincroniza em TEMPO REAL preço base, promoção ativa, tarifas e frete vendedor (inclusive < R$ 79 ME2)
 * de um anúncio específico em `ml_sale_options` e `my_listings` via tópico `items`,
 * permitindo que a aba Precificação & Margem detecte imediatamente saída de campanha promocional
 * ou alteração de frete/preço no Mercado Livre.
 */
export async function syncMercadoLivreItemBySeller(params: {
  sellerId: string;
  mlbId: string;
  force?: boolean;
}): Promise<WebhookSyncOutcome> {
  const cleanMlb = params.mlbId.trim().toUpperCase();
  const cooldownKey = `${params.sellerId}:${cleanMlb}`;
  const lastSyncMs = recentItemWebhookSync.get(cooldownKey) ?? 0;
  if (!params.force && Date.now() - lastSyncMs < ITEM_WEBHOOK_COOLDOWN_MS) {
    return {
      synced: false,
      reason: "item_cooldown_skipped",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }
  recentItemWebhookSync.set(cooldownKey, Date.now());

  const ctx = await resolveActiveMlSellerContext(params.sellerId);
  if (!ctx) {
    return {
      synced: false,
      reason: "seller_not_connected",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }

  // 1. Consulta item + preço promocional ativo (`sale_price`) em paralelo (estritamente HTTP GET)
  const [itemRes, salePriceRes] = await Promise.all([
    mlReadOnlyGet<any>(
      `${ML_API_BASE}/items/${encodeURIComponent(cleanMlb)}`,
      ctx.account,
      ctx.tokenRef
    ),
    mlReadOnlyGet<any>(
      `${ML_API_BASE}/items/${encodeURIComponent(cleanMlb)}/sale_price?context=channel_marketplace`,
      ctx.account,
      ctx.tokenRef
    ).catch(() => ({ ok: false, status: 0, data: null })),
  ]);

  if (!itemRes.ok || !itemRes.data) {
    return {
      synced: false,
      reason: "item_fetch_failed",
      ordersUpserted: 0,
      listingsUpdated: 0,
    };
  }

  const item = itemRes.data;
  const rawBasePrice = Number(
    salePriceRes.ok && salePriceRes.data?.regular_amount != null
      ? salePriceRes.data.regular_amount
      : item.original_price ?? item.base_price ?? item.price ?? 0
  );
  const rawPromoAmount =
    salePriceRes.ok &&
    salePriceRes.data?.amount != null &&
    Number(salePriceRes.data.amount) > 0 &&
    Number(salePriceRes.data.amount) < rawBasePrice
      ? Number(salePriceRes.data.amount)
      : item.original_price && Number(item.price || 0) < Number(item.original_price)
      ? Number(item.price)
      : null;

  const basePrice = round2(rawBasePrice);
  const promoPrice = rawPromoAmount !== null ? round2(rawPromoAmount) : null;
  const activePrice = round2(promoPrice ?? basePrice);

  const listingTypeId = String(item.listing_type_id || "gold_special");
  const categoryId = item.category_id ? String(item.category_id) : "";
  const freeShipping = Boolean(item.shipping?.free_shipping);
  const shippingMode = String(item.shipping?.mode || "").toLowerCase();
  const isMe2 = shippingMode === "me2";
  const isUsed = String(item.condition || "new").toLowerCase() === "used";
  const shouldQuoteShip =
    freeShipping || (isMe2 && (!isUsed || activePrice < 79));

  const lpQuery = new URLSearchParams({
    price: activePrice.toFixed(2),
    listing_type_id: listingTypeId,
  });
  if (categoryId) lpQuery.set("category_id", categoryId);

  // 2. Consulta tarifa oficial + frete vendedor exato no preço ativo em paralelo
  const [lpRes, shipRes] = await Promise.all([
    activePrice > 0
      ? mlReadOnlyGet<any>(
          `${ML_API_BASE}/sites/MLB/listing_prices?${lpQuery.toString()}`,
          ctx.account,
          ctx.tokenRef
        ).catch(() => ({ ok: false, status: 0, data: null }))
      : Promise.resolve({ ok: false, status: 0, data: null }),
    shouldQuoteShip && activePrice > 0
      ? mlReadOnlyGet<any>(
          `${ML_API_BASE}/users/${encodeURIComponent(
            params.sellerId
          )}/shipping_options/free?item_id=${encodeURIComponent(
            cleanMlb
          )}&item_price=${activePrice.toFixed(2)}`,
          ctx.account,
          ctx.tokenRef
        ).catch(() => ({ ok: false, status: 0, data: null }))
      : Promise.resolve({ ok: false, status: 0, data: null }),
  ]);

  let saleFeeAmount = 0;
  let saleFeePct = 0;
  if (lpRes.ok && lpRes.data) {
    const entry = Array.isArray(lpRes.data)
      ? lpRes.data.find((x: any) => x?.listing_type_id === listingTypeId) ?? lpRes.data[0]
      : lpRes.data;
    saleFeeAmount = round2(Number(entry?.sale_fee_amount ?? 0));
    const pctDet = Number(entry?.sale_fee_details?.percentage_fee ?? 0);
    saleFeePct =
      pctDet > 0
        ? round2(pctDet)
        : activePrice > 0 && saleFeeAmount > 0
        ? round2((saleFeeAmount / activePrice) * 100)
        : 0;
  }

  let shippingCostAmount = 0;
  if (shouldQuoteShip && shipRes.ok && shipRes.data) {
    const allCountry = shipRes.data?.coverage?.all_country;
    const listCost = Number(
      allCountry?.list_cost ?? allCountry?.cost ?? shipRes.data?.list_cost ?? 0
    );
    const freeByMeli = Boolean(allCountry?.free_shipping_by_meli);
    const sellerPays =
      freeShipping || (isMe2 && !isUsed) || freeByMeli || (isMe2 && activePrice < 79);
    if (sellerPays && Number.isFinite(listCost) && listCost >= 0) {
      shippingCostAmount = round2(listCost);
    }
  }

  const netReceiveAmount = round2(
    Math.max(0, activePrice - saleFeeAmount - shippingCostAmount)
  );
  const nowIso = new Date().toISOString();
  const admin = createSupabaseAdminClient();

  // 3. Atualiza `ml_sale_options` (fonte canônica da Precificação)
  let saleOptQuery = admin
    .from("ml_sale_options")
    .update({
      title: String(item.title || ""),
      base_price: basePrice,
      promo_price: promoPrice,
      sale_fee_amount: saleFeeAmount,
      sale_fee_pct: saleFeePct,
      shipping_cost_amount: shippingCostAmount,
      free_shipping: freeShipping,
      net_receive_amount: netReceiveAmount,
      status: String(item.status || "active"),
      last_synced_at: nowIso,
      updated_at: nowIso,
    })
    .eq("item_id", cleanMlb)
    .eq("seller_id", params.sellerId);

  if (ctx.scope.organizationId) {
    saleOptQuery = saleOptQuery.eq("organization_id", ctx.scope.organizationId);
  }
  await saleOptQuery;

  // 4. Invalida cache antigo de cotação ML em `pricing_listing_overrides` para refletir imediatamente na Precificação
  if (ctx.scope.organizationId) {
    await admin
      .from("pricing_listing_overrides")
      .update({ cached_ml_quote: null, updated_at: nowIso })
      .eq("organization_id", ctx.scope.organizationId)
      .eq("seller_id", params.sellerId)
      .eq("external_item_id", cleanMlb)
      .then(() => undefined, () => undefined);
  }

  // 5. Atualiza também o espelho `my_listings`
  let mirrorQuery = admin
    .from("my_listings")
    .update({
      current_price: activePrice,
      original_price: promoPrice !== null ? basePrice : null,
      sale_fee_amount: saleFeeAmount,
      sale_fee_pct: saleFeePct,
      shipping_cost: shippingCostAmount,
      free_shipping: freeShipping,
      net_amount: netReceiveAmount,
      available_quantity: Number(item.available_quantity ?? 0),
      sold_quantity: Number(item.sold_quantity ?? 0),
      status: String(item.status || "active"),
      updated_at: nowIso,
    })
    .eq("platform", "mercadolivre")
    .eq("external_id", cleanMlb);

  if (ctx.scope.organizationId) {
    mirrorQuery = mirrorQuery.eq("organization_id", ctx.scope.organizationId);
  } else {
    mirrorQuery = mirrorQuery.eq("user_id", ctx.scope.userId);
  }
  await mirrorQuery;

  return {
    synced: true,
    ordersUpserted: 0,
    listingsUpdated: 1,
  };
}
