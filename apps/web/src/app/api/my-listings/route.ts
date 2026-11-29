import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { resolveUnifiedAuth } from "@/lib/auth/context";
import { sanitizePostgrestFilterValue } from "@/lib/security/url-validator";
import {
  buildCanonicalStoreKey,
  getMarketplaceIntegrations,
  matchesStoreFilter,
  parseCanonicalStoreKey,
} from "@/lib/services/marketplaceIntegrations";

export const dynamic = "force-dynamic";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveUnifiedAuth(req);
    if (!ctx) {
      return NextResponse.json(
        { error: "Não autenticado." },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const { searchParams } = new URL(req.url);
    const platform = searchParams.get("platform");
    const storeFilter = searchParams.get("store") || "all";
    const safeQ = sanitizePostgrestFilterValue(searchParams.get("q"), 100);
    const limit = Math.min(parseInt(searchParams.get("limit") || "1000", 10), 2000);

    const supabaseAdmin = createSupabaseAdminClient();
    const integrations = await getMarketplaceIntegrations({
      userId: ctx.userId,
      organizationId: ctx.organizationId ?? null,
    });

    const parsedStore = parseCanonicalStoreKey(storeFilter);
    const effectivePlatform =
      parsedStore.mode === "canonical" ? parsedStore.platform : platform;

    let query = supabaseAdmin
      .from("my_listings")
      .select("*")
      .eq("user_id", ctx.userId)
      .neq("status", "closed")
      .order("title", { ascending: true })
      .limit(limit);

    if (effectivePlatform && effectivePlatform !== "all") {
      query = query.eq("platform", effectivePlatform);
    }

    if (safeQ) {
      query = query.or(`title.ilike.%${safeQ}%,external_id.ilike.%${safeQ}%`);
    }

    const { data, error } = await query;

    if (error) {
      console.error("[api/my-listings] Erro ao consultar anúncios:", error.message);
      return NextResponse.json({ error: error.message }, { status: 500, headers: CORS_HEADERS });
    }

    const accountNameMap = new Map(
      integrations.map((a) => [`${a.platform}:${a.seller_id}`, a.account_name])
    );

    const formatted = (data || [])
      .map((item: Record<string, any>) => {
        const raw = item.raw_data && typeof item.raw_data === "object" ? item.raw_data : {};
        const sellerId =
          (item.seller_id ? String(item.seller_id) : "") ||
          (raw.seller_id ? String(raw.seller_id) : "") ||
          null;
        const plat = String(item.platform || "mercadolivre") as "mercadolivre" | "shopee";
        const storeName =
          (sellerId && accountNameMap.get(`${plat}:${sellerId}`)) ||
          (item.store_name ? String(item.store_name) : "") ||
          (raw.store_name ? String(raw.store_name) : "") ||
          (plat === "shopee" ? "Shopee" : "Mercado Livre");

        return {
          id: String(item.id),
          platform: plat,
          seller_id: sellerId,
          store_name: storeName,
          store_key: sellerId ? buildCanonicalStoreKey(plat, sellerId) : null,
          external_id: String(item.external_id),
          title: String(item.title),
          current_price: Number(item.current_price || 0),
          product_sku: raw.sku ? String(raw.sku) : null,
          thumbnail_url: item.thumbnail_url ? String(item.thumbnail_url) : null,
          status: String(item.status || "active"),
        };
      })
      .filter((item) =>
        matchesStoreFilter({
          filterRaw: storeFilter,
          orderPlatform: item.platform,
          orderSellerId: item.seller_id,
          orderStoreName: item.store_name,
          accounts: integrations,
        })
      );

    return NextResponse.json(
      {
        success: true,
        items: formatted,
        accounts: integrations,
        total: formatted.length,
      },
      { headers: CORS_HEADERS }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    return NextResponse.json({ error: message }, { status: 500, headers: CORS_HEADERS });
  }
}
