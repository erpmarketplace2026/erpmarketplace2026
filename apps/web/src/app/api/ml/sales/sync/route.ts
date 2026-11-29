import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { parseCanonicalStoreKey } from "@/lib/services/marketplaceIntegrations";
import { syncMercadoLivreSales } from "@/lib/mercadolivre/sales-sync";
import { clampSyncDateRangeToToday } from "@/lib/mercadolivre/shipment-extraction";
import { syncShopeeSalesFromApi } from "@/lib/shopee/shopee-sync";
import { syncSalesRequestSchema } from "@/lib/validators/ml-sales";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/ml/sales/sync
 * Sincroniza pedidos do período respeitando o isolamento multi-loja:
 * - `store = "mercadolivre:<id>"`: sincroniza apenas a loja ML selecionada.
 * - `store = "shopee:<id>"`: sincroniza apenas a loja Shopee selecionada via API V2.
 * - `store = "all"` (ou vazio): sincroniza todas as lojas ML online + lojas Shopee com API V2.
 */
export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json(
      { success: false, error: "Sessão expirada. Faça login novamente." },
      { status: 401 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = syncSalesRequestSchema.safeParse(rawBody);

  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Parâmetros de período inválidos.",
      },
      { status: 400 }
    );
  }

  try {
    const todayBr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    let effectiveFrom = parsed.data.from || todayBr;
    let effectiveTo = parsed.data.to || todayBr;

    if (parsed.data.allSales) {
      const [y, m, d] = todayBr.split("-").map(Number);
      const oneYearAgo = new Date(Date.UTC(y - 1, m - 1, d, 12, 0, 0));
      effectiveFrom = oneYearAgo.toISOString().slice(0, 10);
      effectiveTo = todayBr;
    } else {
      const clamped = clampSyncDateRangeToToday(effectiveFrom, effectiveTo, todayBr);
      effectiveFrom = clamped.from;
      effectiveTo = clamped.to;
    }

    const scope = { userId: ctx.userId, organizationId: ctx.organizationId };
    const parsedStore = parseCanonicalStoreKey(parsed.data.store);

    // Sincronização isolada de uma loja Shopee específica
    if (parsedStore.mode === "canonical" && parsedStore.platform === "shopee") {
      const shpRes = await syncShopeeSalesFromApi({
        scope,
        from: effectiveFrom,
        to: effectiveTo,
        sellerAccountId: parsedStore.sellerId,
      });

      if (shpRes.accountsSynced === 0) {
        return NextResponse.json(
          {
            success: false,
            error:
              shpRes.errors[0]?.message ||
              "Esta loja Shopee está em modo de planilha (sem Partner API configurada). Use o botão 'Importar Pedidos Shopee (.XLSX/.CSV)'.",
          },
          { status: 400 }
        );
      }

      return NextResponse.json({
        success: true,
        accountsSynced: shpRes.accountsSynced,
        ordersFetched: shpRes.ordersUpserted,
        ordersUpserted: shpRes.ordersUpserted,
        pendingOrdersChecked: 0,
        errors: shpRes.errors,
      });
    }

    const targetMlSellerId =
      parsed.data.sellerAccountId ||
      (parsedStore.mode === "canonical" && parsedStore.platform === "mercadolivre"
        ? parsedStore.sellerId
        : undefined);

    const [mlResult, shpResult] = await Promise.all([
      syncMercadoLivreSales({
        scope,
        from: effectiveFrom,
        to: effectiveTo,
        sellerAccountId: targetMlSellerId,
        analysisMode: parsed.data.analysisMode,
        reconcileShippingDates: parsed.data.reconcileShippingDates,
      }),
      parsedStore.mode === "all" && !targetMlSellerId
        ? syncShopeeSalesFromApi({
            scope,
            from: effectiveFrom,
            to: effectiveTo,
          }).catch(() => ({ accountsSynced: 0, ordersUpserted: 0, errors: [] }))
        : Promise.resolve({ accountsSynced: 0, ordersUpserted: 0, errors: [] }),
    ]);

    const totalAccountsSynced = mlResult.accountsSynced + shpResult.accountsSynced;
    const totalUpserted = mlResult.ordersUpserted + shpResult.ordersUpserted;

    if (!mlResult.success && totalAccountsSynced === 0) {
      return NextResponse.json(
        {
          ...mlResult,
          error:
            mlResult.errors[0]?.message ||
            "Não foi possível sincronizar as vendas.",
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ...mlResult,
      success: true,
      accountsSynced: totalAccountsSynced,
      ordersUpserted: totalUpserted,
      errors: [...mlResult.errors, ...shpResult.errors],
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Erro interno ao sincronizar vendas.";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
