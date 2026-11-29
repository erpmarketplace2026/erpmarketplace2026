import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { syncShopeeCatalogFromApi, syncShopeeSalesFromApi } from "@/lib/shopee/shopee-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  try {
    const body = (await req.json().catch(() => ({}))) as {
      target?: "sales" | "catalog" | "both";
      from?: string;
      to?: string;
      sellerAccountId?: string;
    };

    const todayBr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const scope = { userId: ctx.userId, organizationId: ctx.organizationId };
    const target = body.target || "both";

    const [salesRes, catalogRes] = await Promise.all([
      target === "sales" || target === "both"
        ? syncShopeeSalesFromApi({
            scope,
            from: body.from || todayBr,
            to: body.to || todayBr,
            sellerAccountId: body.sellerAccountId,
          })
        : Promise.resolve({ accountsSynced: 0, ordersUpserted: 0, errors: [] }),
      target === "catalog" || target === "both"
        ? syncShopeeCatalogFromApi({
            scope,
            sellerAccountId: body.sellerAccountId,
          })
        : Promise.resolve({ accountsSynced: 0, itemsUpserted: 0, errors: [] }),
    ]);

    return NextResponse.json({
      success: true,
      sales: salesRes,
      catalog: catalogRes,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erro ao sincronizar loja Shopee.";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
