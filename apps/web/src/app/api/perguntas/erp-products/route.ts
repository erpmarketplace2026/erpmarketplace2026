import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { applyTenantFilter } from "@/lib/mercadolivre/tenant-scope";

export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json(
      { success: false, error: "Não autenticado." },
      { status: 401 }
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await applyTenantFilter(
    admin
      .from("erp_products")
      .select(
        "id, code, sku, name, brand, product_type, status, width, height, depth, dimension_unit, weight_grams, suggested_price"
      )
      .neq("status", "inactive")
      .order("name", { ascending: true })
      .limit(200),
    ctx
  );

  if (error) {
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    );
  }

  const products = (data ?? []).map((p: any) => ({
    id: String(p.id),
    code: String(p.code || ""),
    sku: String(p.sku || ""),
    name: String(p.name || ""),
    brand: p.brand ? String(p.brand) : null,
    productType: String(p.product_type || "simple"),
    width: p.width != null ? Number(p.width) : null,
    height: p.height != null ? Number(p.height) : null,
    depth: p.depth != null ? Number(p.depth) : null,
    dimensionUnit: p.dimension_unit === "mm" ? ("mm" as const) : ("cm" as const),
    weightGrams: p.weight_grams != null ? Number(p.weight_grams) : 0,
    suggestedPrice: p.suggested_price != null ? Number(p.suggested_price) : 0,
  }));

  return NextResponse.json({
    success: true,
    products,
  });
}
