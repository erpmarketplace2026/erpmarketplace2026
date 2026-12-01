import React from "react";
import { Header } from "@/components/layout/Header";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getAuthContext } from "@/lib/auth/context";
import {
  applyTenantFilter,
  isMissingColumnError,
  isMissingTableError,
} from "@/lib/mercadolivre/tenant-scope";
import {
  buildCanonicalStoreKey,
  getMarketplaceIntegrations,
} from "@/lib/services/marketplaceIntegrations";
import {
  buildMercadoLivreHierarchy,
  type GroupedFamilyProduct,
  type MyListingItem,
} from "@/lib/catalogo/mlGroupingEngine";
import {
  buildHierarchyFromNormalizedTables,
  fetchAllSupabaseRows,
} from "@/lib/catalogo/mlCatalogRepository";
import type {
  MlFamilyDbRow,
  MlSaleOptionDbRow,
  MlVariationDbRow,
} from "@/types/ml-catalog";
import { CatalogoWorkspaceClient } from "@/components/catalogo/CatalogoWorkspaceClient";

export const dynamic = "force-dynamic";

const SALE_OPTIONS_COLUMNS_EXTENDED =
  "item_id, user_product_id, family_id, seller_id, title, category_id, listing_type_id, catalog_listing, catalog_product_id, has_wholesale, base_price, promo_price, active_price, sale_fee_amount, sale_fee_pct, shipping_cost_amount, free_shipping, shipping_mode_label, shipping_logistic_type, net_receive_amount, visits_7d, sales_7d, sales_30d, units_7d, units_30d, sold_quantity, conversion_rate_7d, health_score, pending_goals_count, recommendation_title, recommendation_action, recommendation_button, missing_video, experience_status, experience_color, experience_score, status, sub_status, permalink, thumbnail_url, last_synced_at";

const SALE_OPTIONS_COLUMNS_BASE =
  "item_id, user_product_id, family_id, seller_id, title, category_id, listing_type_id, catalog_listing, catalog_product_id, has_wholesale, base_price, promo_price, active_price, sale_fee_amount, sale_fee_pct, shipping_cost_amount, free_shipping, shipping_mode_label, shipping_logistic_type, net_receive_amount, visits_7d, sales_7d, sales_30d, sold_quantity, conversion_rate_7d, health_score, pending_goals_count, recommendation_title, recommendation_action, status, sub_status, permalink, thumbnail_url, last_synced_at";

function mapMirrorRowToMyListingItem(
  m: Record<string, unknown>,
  accountNameByKey: Map<string, string>
): MyListingItem {
  const productsField = m.products as
    | { sku?: string; cost_price?: number }
    | Array<{ sku?: string; cost_price?: number }>
    | null;
  const prod = Array.isArray(productsField) ? productsField[0] : productsField;
  const raw =
    m.raw_data && typeof m.raw_data === "object"
      ? (m.raw_data as Record<string, unknown>)
      : {};

  const externalId = String(m.external_id || "");
  const platform = String(m.platform || "mercadolivre");
  const sellerId =
    (m.seller_id ? String(m.seller_id) : "") ||
    (raw.seller_id ? String(raw.seller_id) : "") ||
    null;
  const storeKey = sellerId ? buildCanonicalStoreKey(platform, sellerId) : null;
  const storeName =
    (storeKey && accountNameByKey.get(storeKey)) ||
    (m.store_name ? String(m.store_name) : "") ||
    (raw.store_name ? String(raw.store_name) : "") ||
    (platform === "shopee" ? "Shopee" : "Mercado Livre");

  return {
    id: String(m.id || externalId),
    sku: prod?.sku || String(raw.sku || "SEM-SKU"),
    title: String(m.title || ""),
    price: Number(m.current_price || 0),
    original_price: m.original_price ? Number(m.original_price) : null,
    cost: prod?.cost_price ? Number(prod.cost_price) : 0,
    external_id: externalId,
    platform,
    seller_id: sellerId,
    store_name: storeName,
    store_key: storeKey,
    shipping: String(m.shipping_type || "padrao"),
    listing_type: String(m.listing_type || "gold_special"),
    thumbnail: (m.thumbnail_url as string | null) || null,
    permalink:
      String(m.permalink || "") ||
      (platform === "shopee"
        ? `https://shopee.com.br`
        : externalId
        ? `https://produto.mercadolivre.com.br/${externalId.replace(/^MLB(\d+)/i, "MLB-$1")}`
        : ""),
    status: String(raw.exact_status || m.status || "active"),
    sold_quantity: Number(m.sold_quantity || 0),
    available_quantity: Number(m.available_quantity || 0),
    visits: Number(m.visits || 0),
    sales_last_7_days: Number(m.sales_last_7_days || 0),
    sales_last_30_days: Number(m.sales_last_30_days || 0),
    variations: Array.isArray(m.variations)
      ? (m.variations as MyListingItem["variations"])
      : [],
    family_id: (m.family_id as string | null) || (raw.family_id as string | null) || null,
    family_name:
      (m.family_name as string | null) || (raw.family_name as string | null) || null,
    user_product_id:
      (m.user_product_id as string | null) || (raw.user_product_id as string | null) || null,
    parent_item_id:
      (m.parent_item_id as string | null) || (raw.parent_item_id as string | null) || null,
    catalog_product_id:
      (m.catalog_product_id as string | null) ||
      (raw.catalog_product_id as string | null) ||
      null,
    is_catalog: Boolean(m.is_catalog ?? raw.is_catalog ?? false),
    variation_label: (raw.variation_label as string | null) || null,
    sale_fee_amount:
      m.sale_fee_amount !== undefined && m.sale_fee_amount !== null
        ? Number(m.sale_fee_amount)
        : raw.sale_fee_amount !== undefined
        ? Number(raw.sale_fee_amount)
        : null,
    sale_fee_pct:
      m.sale_fee_pct !== undefined && m.sale_fee_pct !== null
        ? Number(m.sale_fee_pct)
        : raw.sale_fee_pct !== undefined
        ? Number(raw.sale_fee_pct)
        : null,
    shipping_cost:
      m.shipping_cost !== undefined && m.shipping_cost !== null
        ? Number(m.shipping_cost)
        : raw.shipping_cost !== undefined
        ? Number(raw.shipping_cost)
        : null,
    free_shipping:
      typeof m.free_shipping === "boolean"
        ? m.free_shipping
        : typeof raw.free_shipping === "boolean"
        ? raw.free_shipping
        : null,
    net_amount:
      m.net_amount !== undefined && m.net_amount !== null
        ? Number(m.net_amount)
        : raw.net_amount !== undefined
        ? Number(raw.net_amount)
        : null,
    quality_score:
      m.quality_score !== undefined && m.quality_score !== null
        ? Number(m.quality_score)
        : raw.quality_score !== undefined
        ? Number(raw.quality_score)
        : null,
    sub_status: (m.sub_status as string | null) || (raw.sub_status as string | null) || null,
    has_wholesale: Boolean(raw.has_wholesale),
    raw_data: raw,
  };
}

export default async function CatalogoPage() {
  const ctx = await getAuthContext();
  const supabase = createSupabaseAdminClient();

  let families: GroupedFamilyProduct[] = [];
  let migrationRequired = false;
  let integrations: Awaited<ReturnType<typeof getMarketplaceIntegrations>> = [];

  if (ctx) {
    integrations = await getMarketplaceIntegrations({
      userId: ctx.userId,
      organizationId: ctx.organizationId,
    });

    const mlAccountNameBySellerId = new Map<string, string>();
    const accountNameByKey = new Map<string, string>();
    for (const acc of integrations) {
      accountNameByKey.set(acc.store_key, acc.account_name);
      if (acc.platform === "mercadolivre") {
        mlAccountNameBySellerId.set(acc.seller_id, acc.account_name);
      }
    }

    const loadSaleOptionsPaginated = async (cols: string) =>
      fetchAllSupabaseRows<MlSaleOptionDbRow>((from, to) =>
        applyTenantFilter(
          supabase
            .from("ml_sale_options")
            .select(cols)
            .neq("status", "closed")
            .order("item_id", { ascending: true })
            .range(from, to),
          ctx
        ) as unknown as PromiseLike<{
          data: MlSaleOptionDbRow[] | null;
          error: { code?: string; message?: string } | null;
        }>
      );

    const [familiesRes, variationsRes, initialOptionsRes, mirrorRes] = await Promise.all([
      fetchAllSupabaseRows<MlFamilyDbRow>((from, to) =>
        applyTenantFilter(
          supabase
            .from("ml_families")
            .select(
              "family_id, seller_id, is_official_family_id, title, thumbnail_url, status, last_synced_at"
            )
            .neq("status", "closed")
            .order("family_id", { ascending: true })
            .range(from, to),
          ctx
        ) as unknown as PromiseLike<{
          data: MlFamilyDbRow[] | null;
          error: { code?: string; message?: string } | null;
        }>
      ),
      fetchAllSupabaseRows<MlVariationDbRow>((from, to) =>
        applyTenantFilter(
          supabase
            .from("ml_variations")
            .select(
              "user_product_id, family_id, seller_id, variation_name, sku, thumbnail_url, available_quantity, mlbs_list, last_synced_at"
            )
            .order("user_product_id", { ascending: true })
            .range(from, to),
          ctx
        ) as unknown as PromiseLike<{
          data: MlVariationDbRow[] | null;
          error: { code?: string; message?: string } | null;
        }>
      ),
      loadSaleOptionsPaginated(SALE_OPTIONS_COLUMNS_EXTENDED),
      fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("my_listings")
          .select("*, products (sku, cost_price)")
          .eq("user_id", ctx.userId)
          .neq("status", "closed")
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: Array<Record<string, unknown>> | null;
          error: { code?: string; message?: string } | null;
        }>
      ),
    ]);

    const optionsRes =
      initialOptionsRes.error && isMissingColumnError(initialOptionsRes.error)
        ? await loadSaleOptionsPaginated(SALE_OPTIONS_COLUMNS_BASE)
        : initialOptionsRes;

    const normalizedSellerIds = new Set<string>();

    if (
      isMissingTableError(familiesRes.error) ||
      isMissingTableError(variationsRes.error) ||
      isMissingTableError(optionsRes.error)
    ) {
      migrationRequired = true;
    } else if (
      !familiesRes.error &&
      !variationsRes.error &&
      !optionsRes.error &&
      familiesRes.data.length > 0
    ) {
      for (const f of familiesRes.data) {
        if (f.seller_id) normalizedSellerIds.add(String(f.seller_id));
      }
      const normalizedView = buildHierarchyFromNormalizedTables(
        familiesRes.data,
        variationsRes.data,
        optionsRes.data,
        mlAccountNameBySellerId
      );
      families.push(...normalizedView.families);
    }

    if (mirrorRes.data.length > 0) {
      const complementRows = mirrorRes.data.filter((m) => {
        const plat = String(m.platform || "mercadolivre");
        if (plat === "shopee") return true;
        const raw =
          m.raw_data && typeof m.raw_data === "object"
            ? (m.raw_data as Record<string, unknown>)
            : {};
        const sellerId =
          (m.seller_id ? String(m.seller_id) : "") ||
          (raw.seller_id ? String(raw.seller_id) : "");
        if (!sellerId) return normalizedSellerIds.size === 0;
        return !normalizedSellerIds.has(sellerId);
      });

      if (complementRows.length > 0) {
        const mappedItems = complementRows.map((m) =>
          mapMirrorRowToMyListingItem(m, accountNameByKey)
        );
        families.push(...buildMercadoLivreHierarchy(mappedItems));
      }
    }
  }

  return (
    <>
      <Header platformName="Anúncios & Catálogo Multi-Loja" />
      <main className="p-4 flex-1 min-w-0">
        <CatalogoWorkspaceClient
          families={families}
          stores={integrations.map((acc) => ({
            id: acc.id,
            platform: acc.platform,
            store_key: acc.store_key,
            seller_id: acc.seller_id,
            account_name: acc.account_name,
            status: acc.status,
          }))}
          migrationRequired={migrationRequired}
        />
      </main>
    </>
  );
}
