import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  markReauthRequired,
  parseCanonicalStoreKey,
} from "@/lib/services/marketplaceIntegrations";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  extractItemSku,
  extractMercadoLivreCatalog,
  extractVariationName,
  normalizeItemStatus,
} from "@/lib/mercadolivre/catalog-sync";
import { isMissingColumnError, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import { syncShopeeCatalogFromApi } from "@/lib/shopee/shopee-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Sincronização Multi-Loja do Catálogo (Mercado Livre User Products 3 Níveis + Shopee V2):
 * - Quando `store` / `sellerAccountId` é informado, sincroniza APENAS aquela loja isoladamente.
 * - Quando omitido ("all"), sincroniza TODAS as lojas online sem misturar nem fechar anúncios de outras lojas.
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await getAuthContext();
    if (!ctx) {
      return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      store?: string;
      sellerAccountId?: string;
    };
    const storeParsed = parseCanonicalStoreKey(body.store);

    const scope = { userId: ctx.userId, organizationId: ctx.organizationId };
    const integrations = await getMarketplaceIntegrations(scope);

    // Se o usuário selecionou especificamente uma loja da Shopee no seletor
    if (storeParsed.mode === "canonical" && storeParsed.platform === "shopee") {
      const shpRes = await syncShopeeCatalogFromApi({
        scope,
        sellerAccountId: storeParsed.sellerId,
      });
      if (shpRes.accountsSynced === 0 && shpRes.errors.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: shpRes.errors[0].message,
          },
          { status: 400 }
        );
      }
      return NextResponse.json({
        success: true,
        message: `Catálogo Shopee sincronizado: ${shpRes.itemsUpserted} anúncios atualizados!`,
        syncedCount: shpRes.itemsUpserted,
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

    // No modo "all", também tenta sincronizar lojas Shopee que tenham API V2 configurada (silencioso se manual)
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
          message: `${shopeeSyncedItems} anúncios da Shopee sincronizados com sucesso!`,
          syncedCount: shopeeSyncedItems,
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
            "Nenhuma loja online encontrada para sincronizar via API. Conecte sua loja em Configurações (ou importe planilha para Shopee).",
        },
        { status: 400 }
      );
    }

    const supabase = createSupabaseAdminClient();
    const nowIso = new Date().toISOString();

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
      const { totalFound, authFailedStatus, enrichedItems, normalized } =
        await extractMercadoLivreCatalog(sellerIdStr, accessToken);

      if (authFailedStatus && totalFound === 0) {
        await markReauthRequired(
          mlAccount.id,
          `Autorização expirada ou revogada pelo Mercado Livre (HTTP ${authFailedStatus}).`
        );
        accountErrors.push(`${mlAccount.account_name}: reautorização necessária.`);
        continue;
      }

      if (totalFound === 0) {
        accountsSynced++;
        syncedAccountNames.push(mlAccount.account_name);
        continue;
      }

      const { error: rpcError } = await supabase.rpc("sync_ml_catalog_hierarchy", {
        p_organization_id: ctx.organizationId ?? null,
        p_user_id: ctx.userId,
        p_seller_id: sellerIdStr,
        p_families: normalized.families,
        p_variations: normalized.variations,
        p_sale_options: normalized.saleOptions,
      });

      if (rpcError) {
        const msg = (rpcError.message || "").toLowerCase();
        if (
          isMissingTableError(rpcError) ||
          rpcError.code === "PGRST202" ||
          msg.includes("sync_ml_catalog_hierarchy") ||
          msg.includes("could not find the function")
        ) {
          migrationPending = true;
        } else {
          accountErrors.push(`${mlAccount.account_name}: ${rpcError.message}`);
          continue;
        }
      }

      // Garante SKUs cadastrados em `products` (compartilhado no ERP pelo SKU)
      const syncedExternalIds = new Set<string>();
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
        for (let i = 0; i < uniqueSkus.length; i += 300) {
          const chunk = uniqueSkus.slice(i, i + 300);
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

      const mirrorRows: Record<string, unknown>[] = [];
      for (const entry of enrichedItems) {
        const { item } = entry;
        syncedExternalIds.add(item.id);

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
            ? String(item.sub_status[0])
            : null;
        const normalizedStatus = normalizeItemStatus(item.status);
        const legacyStatus =
          normalizedStatus === "active"
            ? "active"
            : normalizedStatus === "paused" || normalizedStatus === "under_review"
            ? "paused"
            : "closed";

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
            console.warn("[my-listings/sync] Aviso ao espelhar lote em my_listings:", mirrorErr.message);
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

      // ISOLAMENTO ESTRITO MULTI-LOJA: Inativa obsoletos APENAS desta loja (`seller_id === sellerIdStr`)
      if (syncedExternalIds.size > 0) {
        if (mirrorColumnsAvailable) {
          const { data: existingMirror } = await supabase
            .from("my_listings")
            .select("id, external_id")
            .eq("user_id", ctx.userId)
            .eq("platform", "mercadolivre")
            .eq("seller_id", sellerIdStr)
            .neq("status", "closed");

          const obsoleteIds = (existingMirror || [])
            .filter((row) => row.external_id && !syncedExternalIds.has(row.external_id))
            .map((row) => row.id);

          if (obsoleteIds.length > 0) {
            await supabase
              .from("my_listings")
              .update({ status: "closed", updated_at: nowIso })
              .in("id", obsoleteIds);
          }
        } else {
          const { data: existingLegacy } = await supabase
            .from("my_listings")
            .select("id, external_id, raw_data")
            .eq("user_id", ctx.userId)
            .eq("platform", "mercadolivre")
            .neq("status", "closed");

          const obsoleteIds = (existingLegacy || [])
            .filter((row) => {
              const rawSeller =
                row.raw_data && typeof row.raw_data === "object"
                  ? String((row.raw_data as Record<string, unknown>).seller_id || "")
                  : "";
              return (
                rawSeller === sellerIdStr &&
                row.external_id &&
                !syncedExternalIds.has(row.external_id)
              );
            })
            .map((row) => row.id);

          if (obsoleteIds.length > 0) {
            await supabase
              .from("my_listings")
              .update({ status: "closed", updated_at: nowIso })
              .in("id", obsoleteIds);
          }
        }
      }

      totalFamiliesCount += normalized.families.length;
      totalVariationsCount += normalized.variations.length;
      totalOptionsCount += normalized.saleOptions.length;
      accountsSynced++;
      syncedAccountNames.push(mlAccount.account_name);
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
