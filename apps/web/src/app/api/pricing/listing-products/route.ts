import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { buildEnrichedErpProducts } from "@/lib/erp/ppf-calculator";
import { resolveSkuCostAndIpi } from "@/lib/pricing/cost-resolver";
import { Decimal } from "@/lib/pricing/decimal";
import {
  PricingApiError,
  recordPricingAuditLog,
  requirePricingAccess,
  type PricingDbClient,
} from "@/lib/pricing/feature-flag";
import type { ErpPpfRoll, ErpProduct } from "@/types/erp-products";

export const dynamic = "force-dynamic";

const saveListingProductsBodySchema = z.object({
  canonicalListingKey: z.string().trim().min(3),
  platform: z.enum(["mercadolivre", "shopee"]),
  sellerId: z.string().trim().min(1),
  externalItemId: z.string().trim().min(2),
  listingSku: z.string().trim().nullable().optional(),
  listingTitle: z.string().trim().nullable().optional(),
  listingThumbnail: z.string().trim().nullable().optional(),
  kitName: z.string().trim().max(220).nullable().optional(),
  profileId: z.string().uuid().nullable().optional(),
  items: z
    .array(
      z.object({
        productId: z.string().uuid("Produto inválido."),
        quantity: z.coerce.number().positive("Quantidade deve ser maior que zero.").max(10000),
      })
    )
    .max(50),
});

function handleRouteError(err: unknown) {
  if (err instanceof PricingApiError) {
    return NextResponse.json(
      { success: false, code: err.code, error: err.message },
      { status: err.status }
    );
  }
  if (err instanceof z.ZodError) {
    return NextResponse.json(
      {
        success: false,
        code: "VALIDATION_ERROR",
        error: err.issues[0]?.message || "Dados inválidos.",
      },
      { status: 400 }
    );
  }
  const message =
    err instanceof Error ? err.message : "Erro ao processar produtos do anúncio.";
  return NextResponse.json({ success: false, error: message }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    const db = createSupabaseAdminClient() as unknown as PricingDbClient;
    const auth = await getAuthContext();
    const { tenant } = await requirePricingAccess({ db, auth, action: "read" });

    const platform = request.nextUrl.searchParams.get("platform")?.trim() || "";
    const externalItemId =
      request.nextUrl.searchParams.get("externalItemId")?.trim().toUpperCase() || "";

    const [productsRes, kitItemsRes, rollsRes, costsRes, protheusRes, profilesRes, linksRes] =
      await Promise.all([
        db
          .from("erp_products")
          .select("*")
          .eq("organization_id", tenant.organizationId)
          .neq("status", "inactive")
          .order("name", { ascending: true }),
        db
          .from("erp_kit_items")
          .select("*")
          .eq("organization_id", tenant.organizationId)
          .order("sort_order", { ascending: true }),
        db
          .from("erp_ppf_rolls")
          .select("*")
          .eq("organization_id", tenant.organizationId),
        db
          .from("pricing_product_costs")
          .select("product_id, cost_amount, ipi_pct_points, default_profile_id, cost_updated_at")
          .eq("organization_id", tenant.organizationId),
        db
          .from("pricing_code_links")
          .select("internal_product_id, external_code")
          .eq("organization_id", tenant.organizationId)
          .eq("external_system", "protheus")
          .eq("link_status", "confirmed"),
        db
          .from("pricing_profiles")
          .select("id, name")
          .eq("organization_id", tenant.organizationId),
        platform && externalItemId
          ? db
              .from("erp_listing_links")
              .select("*")
              .eq("organization_id", tenant.organizationId)
              .eq("platform", platform)
              .ilike("external_listing_id", externalItemId)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);

    const enriched = buildEnrichedErpProducts(
      (productsRes.data ?? []) as ErpProduct[],
      (rollsRes.data ?? []) as ErpPpfRoll[],
      (kitItemsRes.data ?? []) as any[]
    );

    const profileNameById = new Map<string, string>(
      (profilesRes.data ?? []).map((p: any) => [String(p.id), String(p.name)])
    );
    const costByProdId = new Map<string, any>(
      (costsRes.data ?? []).map((c: any) => [String(c.product_id), c])
    );
    const protheusByProdId = new Map<string, string>(
      (protheusRes.data ?? []).map((l: any) => [
        String(l.internal_product_id),
        String(l.external_code),
      ])
    );

    const catalog = enriched.map((p) => {
      const c = costByProdId.get(p.id);
      const unitCostRs =
        c?.cost_amount !== null && c?.cost_amount !== undefined
          ? Decimal.from(c.cost_amount).toFixed(2)
          : Decimal.from(p.computed_total_cost ?? 0).toFixed(2);
      const ipiPctPoints =
        c?.ipi_pct_points !== null && c?.ipi_pct_points !== undefined
          ? Decimal.from(c.ipi_pct_points).toFixed(2)
          : "0.00";
      const defaultProfileId = c?.default_profile_id ? String(c.default_profile_id) : null;

      return {
        id: p.id,
        code: p.code,
        sku: p.sku,
        protheusCode: protheusByProdId.get(p.id) ?? null,
        name: p.name,
        category: p.category ?? null,
        productType: p.product_type,
        unitCostRs,
        ipiPctPoints,
        defaultProfileId,
        defaultProfileName: defaultProfileId
          ? profileNameById.get(defaultProfileId) ?? null
          : null,
        costVerifiedAt: c?.cost_updated_at ? String(c.cost_updated_at) : null,
        kitComponents:
          p.product_type === "kit"
            ? (p.kit_items ?? []).map((ki) => ({
                productId: ki.component_product_id,
                quantity: ki.quantity,
              }))
            : [],
      };
    });

    const catalogById = new Map(catalog.map((c) => [c.id, c]));
    let currentSelection: {
      isKit: boolean;
      linkedProductId: string | null;
      kitName: string | null;
      items: Array<{ productId: string; quantity: number }>;
    } = {
      isKit: false,
      linkedProductId: null,
      kitName: null,
      items: [],
    };

    const existingLink = linksRes.data as any;
    if (existingLink?.product_id) {
      const linked = catalogById.get(String(existingLink.product_id));
      if (linked) {
        if (linked.productType === "kit" && linked.kitComponents.length > 0) {
          currentSelection = {
            isKit: true,
            linkedProductId: linked.id,
            kitName: linked.name,
            items: linked.kitComponents,
          };
        } else {
          currentSelection = {
            isKit: false,
            linkedProductId: linked.id,
            kitName: null,
            items: [
              {
                productId: linked.id,
                quantity: Number(existingLink.quantity_per_sale ?? 1) || 1,
              },
            ],
          };
        }
      }
    }

    return NextResponse.json({
      success: true,
      catalog,
      currentSelection,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const db = createSupabaseAdminClient() as unknown as PricingDbClient;
    const auth = await getAuthContext();
    const { tenant } = await requirePricingAccess({ db, auth, action: "draft" });

    const rawBody = await request.json().catch(() => ({}));
    const parsed = saveListingProductsBodySchema.parse(rawBody);
    const normalizedExtId = parsed.externalItemId.trim().toUpperCase();
    const nowIso = new Date().toISOString();

    // 1. Caso 0 itens: remove vínculo existente do anúncio
    if (parsed.items.length === 0) {
      await db
        .from("erp_listing_links")
        .delete()
        .eq("organization_id", tenant.organizationId)
        .eq("platform", parsed.platform)
        .ilike("external_listing_id", normalizedExtId);

      await recordPricingAuditLog(db, {
        tenant,
        actionType: "code_link_rejected",
        entityType: "erp_listing_links",
        entityId: parsed.canonicalListingKey,
        metadata: { source: "listing_products_drawer", unlinked: true },
      });

      return NextResponse.json({
        success: true,
        message: "Vínculo de produto removido deste anúncio.",
        internalProductId: null,
        isKit: false,
        resolvedCostRs: null,
        resolvedIpiPctPoints: null,
        resolvedProfileId: null,
      });
    }

    // 2. Agrupa quantidades de produtos repetidos e valida propriedade multi-tenant
    const mergedMap = new Map<string, number>();
    for (const it of parsed.items) {
      mergedMap.set(it.productId, (mergedMap.get(it.productId) ?? 0) + it.quantity);
    }
    const uniqueItems = Array.from(mergedMap.entries()).map(([productId, quantity]) => ({
      productId,
      quantity,
    }));

    const selectedIds = uniqueItems.map((i) => i.productId);
    const [{ data: selectedProducts }, { data: selectedCosts }] = await Promise.all([
      db
        .from("erp_products")
        .select("*")
        .eq("organization_id", tenant.organizationId)
        .in("id", selectedIds),
      db
        .from("pricing_product_costs")
        .select("*")
        .eq("organization_id", tenant.organizationId)
        .in("product_id", selectedIds),
    ]);

    if (!selectedProducts || selectedProducts.length !== selectedIds.length) {
      throw new PricingApiError(
        404,
        "PRODUCT_NOT_FOUND",
        "Um ou mais produtos selecionados não pertencem a esta organização."
      );
    }

    const prodById = new Map<string, any>(
      selectedProducts.map((p: any) => [String(p.id), p])
    );
    const costById = new Map<string, any>(
      (selectedCosts ?? []).map((c: any) => [String(c.product_id), c])
    );

    const { data: existingLink } = await db
      .from("erp_listing_links")
      .select("*")
      .eq("organization_id", tenant.organizationId)
      .eq("platform", parsed.platform)
      .ilike("external_listing_id", normalizedExtId)
      .maybeSingle();

    let targetProductId: string;
    let quantityPerSale = 1;
    let isKit = false;
    let resolvedCostRs: string | null = null;
    let resolvedIpiPctPoints: string | null = null;
    let resolvedProfileId: string | null = parsed.profileId ?? null;

    if (uniqueItems.length === 1) {
      // Produto único (com quantidade 1 ou N por venda)
      const single = uniqueItems[0];
      targetProductId = single.productId;
      quantityPerSale = single.quantity;

      const prod = prodById.get(single.productId);
      const fiscal = costById.get(single.productId) ?? null;
      isKit = prod.product_type === "kit";

      if (!resolvedProfileId && fiscal?.default_profile_id) {
        resolvedProfileId = String(fiscal.default_profile_id);
      }

      const resolved = resolveSkuCostAndIpi({
        ipiType: "entrada",
        quantityPerSale: String(quantityPerSale),
        pricingProductCost: fiscal
          ? {
              costAmount: fiscal.cost_amount,
              costSource: fiscal.cost_source,
              costUpdatedAt: fiscal.cost_updated_at,
              ipiPctPoints: fiscal.ipi_pct_points,
              ipiSource: fiscal.ipi_source,
              ipiUpdatedAt: fiscal.ipi_updated_at,
            }
          : null,
        erpProduct: {
          productId: String(prod.id),
          sku: String(prod.sku),
          productType: prod.product_type,
          usesPpfRoll: Boolean(prod.uses_ppf_roll),
          manualCost: String(prod.manual_cost ?? 0),
          extraCost: String(prod.extra_cost ?? 0),
          ppfCalculatedCost: String(prod.ppf_calculated_cost ?? 0),
          computedTotalCost: String(prod.total_cost ?? prod.manual_cost ?? 0),
          updatedAt: prod.updated_at ? String(prod.updated_at) : null,
        },
      });
      resolvedCostRs =
        resolved.costRs !== null && resolved.costRs !== undefined
          ? Decimal.from(resolved.costRs).toFixed(2)
          : null;
      resolvedIpiPctPoints =
        resolved.ipiPctPoints !== null && resolved.ipiPctPoints !== undefined
          ? Decimal.from(resolved.ipiPctPoints).toFixed(2)
          : "0.00";
    } else {
      // 2+ produtos: cria ou atualiza um Kit reutilizável (`erp_products` + `erp_kit_items`)!
      isKit = true;
      quantityPerSale = 1;

      const kitComponentsForResolver = uniqueItems.map((item) => {
        const comp = prodById.get(item.productId);
        const compFiscal = costById.get(item.productId);
        const unitCost =
          compFiscal?.cost_amount !== null && compFiscal?.cost_amount !== undefined
            ? String(compFiscal.cost_amount)
            : String(comp.total_cost ?? comp.manual_cost ?? 0);
        const compIpi =
          compFiscal?.ipi_pct_points !== null && compFiscal?.ipi_pct_points !== undefined
            ? String(compFiscal.ipi_pct_points)
            : "0.00";
        return {
          componentProductId: item.productId,
          componentSku: String(comp.sku),
          quantity: String(item.quantity),
          unitCostRs: unitCost,
          ipiPctPoints: compIpi,
        };
      });

      const resolvedKit = resolveSkuCostAndIpi({
        ipiType: "entrada",
        quantityPerSale: "1",
        erpProduct: {
          productId: "kit-preview",
          sku: `KIT-${normalizedExtId}`,
          productType: "kit",
          usesPpfRoll: false,
          manualCost: "0",
          extraCost: "0",
          ppfCalculatedCost: "0",
          computedTotalCost: "0",
          kitComponents: kitComponentsForResolver,
        },
      });

      resolvedCostRs =
        resolvedKit.costRs !== null && resolvedKit.costRs !== undefined
          ? Decimal.from(resolvedKit.costRs).toFixed(2)
          : "0.00";
      resolvedIpiPctPoints =
        resolvedKit.ipiPctPoints !== null && resolvedKit.ipiPctPoints !== undefined
          ? Decimal.from(resolvedKit.ipiPctPoints).toFixed(2)
          : "0.00";

      // Se todos os componentes usam o mesmo perfil fiscal e nenhum foi forçado, herda automaticamente
      if (!resolvedProfileId) {
        const compProfiles = new Set(
          uniqueItems
            .map((it) => costById.get(it.productId)?.default_profile_id)
            .filter(Boolean)
            .map((id) => String(id))
        );
        if (compProfiles.size === 1) {
          resolvedProfileId = Array.from(compProfiles)[0];
        }
      }

      const kitCode = `KIT-${normalizedExtId}`.slice(0, 60);
      const kitDisplayName =
        parsed.kitName?.trim() ||
        `Kit — ${(parsed.listingTitle || normalizedExtId).trim()}`.slice(0, 210);

      // Reaproveita kit existente vinculado ao anúncio ou cria um novo Kit reutilizável em `erp_products`
      let existingKitId: string | null = null;
      if (existingLink?.product_id) {
        const { data: prevProd } = await db
          .from("erp_products")
          .select("id, product_type")
          .eq("organization_id", tenant.organizationId)
          .eq("id", existingLink.product_id)
          .maybeSingle();
        if (prevProd?.product_type === "kit") {
          existingKitId = String(prevProd.id);
        }
      }

      if (!existingKitId) {
        const { data: kitByCode } = await db
          .from("erp_products")
          .select("id, product_type")
          .eq("organization_id", tenant.organizationId)
          .eq("code", kitCode)
          .maybeSingle();
        if (kitByCode?.product_type === "kit") {
          existingKitId = String(kitByCode.id);
        }
      }

      const kitTotalCostNum = Number(resolvedCostRs);

      if (existingKitId) {
        await db
          .from("erp_products")
          .update({
            name: kitDisplayName,
            total_cost: kitTotalCostNum,
            updated_at: nowIso,
          })
          .eq("organization_id", tenant.organizationId)
          .eq("id", existingKitId);
        targetProductId = existingKitId;
      } else {
        const { data: createdKit, error: kitErr } = await db
          .from("erp_products")
          .insert({
            organization_id: tenant.organizationId,
            user_id: tenant.userId,
            product_type: "kit",
            code: kitCode,
            sku: kitCode,
            name: kitDisplayName,
            category: "Kit",
            unit: "KIT",
            status: "active",
            cost_category: "material",
            uses_ppf_roll: false,
            manual_cost: 0,
            extra_cost: 0,
            total_cost: kitTotalCostNum,
            suggested_price: 0,
            min_price: 0,
            stock_quantity: 0,
            min_stock_quantity: 0,
            weight_grams: 0,
            photos: [],
          })
          .select("id")
          .single();

        if (kitErr || !createdKit?.id) {
          throw new PricingApiError(
            500,
            "KIT_CREATE_FAILED",
            kitErr?.message || "Erro ao criar kit reutilizável no cadastro de produtos."
          );
        }
        targetProductId = String(createdKit.id);
      }

      // Atualiza composição BOM em `erp_kit_items`
      await db
        .from("erp_kit_items")
        .delete()
        .eq("organization_id", tenant.organizationId)
        .eq("kit_product_id", targetProductId);

      const { error: bomErr } = await db.from("erp_kit_items").insert(
        uniqueItems.map((it, idx) => ({
          organization_id: tenant.organizationId,
          user_id: tenant.userId,
          kit_product_id: targetProductId,
          component_product_id: it.productId,
          quantity: it.quantity,
          sort_order: idx,
        }))
      );

      if (bomErr) {
        throw new PricingApiError(
          500,
          "KIT_BOM_FAILED",
          `Erro ao salvar itens do kit: ${bomErr.message}`
        );
      }

      if (resolvedProfileId) {
        await db.from("pricing_product_costs").upsert(
          {
            organization_id: tenant.organizationId,
            product_id: targetProductId,
            cost_amount: null,
            cost_source: "manual",
            ipi_pct_points: null,
            ipi_source: "manual",
            default_profile_id: resolvedProfileId,
            updated_by: tenant.userId,
            updated_at: nowIso,
          },
          { onConflict: "organization_id,product_id" }
        );
      }
    }

    // 3. Upsert do vínculo do anúncio em `erp_listing_links`
    const linkPayload = {
      platform: parsed.platform,
      external_listing_id: normalizedExtId,
      listing_sku: parsed.listingSku?.trim() || null,
      listing_title: parsed.listingTitle?.trim() || null,
      listing_thumbnail: parsed.listingThumbnail?.trim() || null,
      product_id: targetProductId,
      quantity_per_sale: quantityPerSale,
      updated_at: nowIso,
    };

    if (existingLink?.id) {
      await db
        .from("erp_listing_links")
        .update(linkPayload)
        .eq("organization_id", tenant.organizationId)
        .eq("id", existingLink.id);
    } else {
      await db.from("erp_listing_links").insert({
        ...linkPayload,
        organization_id: tenant.organizationId,
        user_id: tenant.userId,
        auto_sync_cost_template: false,
      });
    }

    // 4. Se houver perfil resolvido, sincroniza no override do anúncio caso ainda não exista perfil explícito
    if (resolvedProfileId) {
      const { data: ov } = await db
        .from("pricing_listing_overrides")
        .select("id, profile_id")
        .eq("organization_id", tenant.organizationId)
        .eq("canonical_listing_key", parsed.canonicalListingKey)
        .maybeSingle();

      if (ov?.id) {
        if (!ov.profile_id) {
          await db
            .from("pricing_listing_overrides")
            .update({ profile_id: resolvedProfileId, updated_by: tenant.userId, updated_at: nowIso })
            .eq("organization_id", tenant.organizationId)
            .eq("id", ov.id);
        }
      } else {
        await db.from("pricing_listing_overrides").insert({
          organization_id: tenant.organizationId,
          canonical_listing_key: parsed.canonicalListingKey,
          platform: parsed.platform,
          seller_id: parsed.sellerId,
          external_item_id: normalizedExtId,
          external_variation_id: parsed.canonicalListingKey.split(":")[3] || "root",
          profile_id: resolvedProfileId,
          updated_by: tenant.userId,
          updated_at: nowIso,
        });
      }
    }

    await recordPricingAuditLog(db, {
      tenant,
      actionType: "code_link_confirmed",
      entityType: "erp_listing_links",
      entityId: parsed.canonicalListingKey,
      afterState: {
        internalProductId: targetProductId,
        isKit,
        itemsCount: uniqueItems.length,
        resolvedCostRs,
        resolvedIpiPctPoints,
        resolvedProfileId,
      },
      metadata: { source: "listing_products_drawer", isKit },
    });

    return NextResponse.json({
      success: true,
      message: isKit
        ? `Kit com ${uniqueItems.length} produtos salvo no cadastro ERP e vinculado ao anúncio.`
        : "Produto vinculado ao anúncio com sucesso.",
      internalProductId: targetProductId,
      isKit,
      resolvedCostRs,
      resolvedIpiPctPoints,
      resolvedProfileId,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
