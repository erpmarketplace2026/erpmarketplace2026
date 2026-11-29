import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { getMarketplaceIntegrations } from "@/lib/services/marketplaceIntegrations";
import { importShopeeSpreadsheet } from "@/lib/shopee/shopee-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    const sellerId = String(formData.get("sellerId") || "").trim();
    const reportTypeRaw = String(formData.get("reportType") || "auto").trim();
    const forcedType =
      reportTypeRaw === "orders" || reportTypeRaw === "listings" ? reportTypeRaw : "auto";

    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { success: false, error: "Selecione um arquivo .xlsx ou .csv exportado da Shopee." },
        { status: 400 }
      );
    }

    const scope = { userId: ctx.userId, organizationId: ctx.organizationId };
    const integrations = await getMarketplaceIntegrations(scope);
    const shopeeAccounts = integrations.filter((i) => i.platform === "shopee" && i.is_active);

    if (shopeeAccounts.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Cadastre sua loja Shopee em Configurações & APIs antes de importar relatórios.",
        },
        { status: 400 }
      );
    }

    const targetAccount = sellerId
      ? shopeeAccounts.find((a) => a.seller_id === sellerId || a.id === sellerId)
      : shopeeAccounts.length === 1
      ? shopeeAccounts[0]
      : null;

    if (!targetAccount) {
      return NextResponse.json(
        {
          success: false,
          error: "Selecione exatamente para qual loja Shopee deseja importar a planilha.",
        },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const result = await importShopeeSpreadsheet({
      scope,
      account: targetAccount,
      buffer,
      fileName: file.name,
      forcedType,
    });

    const label = result.reportType === "orders" ? "pedidos/itens" : "anúncios";
    return NextResponse.json({
      success: true,
      ...result,
      message: `Importação concluída na loja "${result.storeName}": ${result.upsertedCount} ${label} sincronizados com sucesso!`,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erro ao importar planilha da Shopee.";
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
