import { NextRequest, NextResponse } from "next/server";
import { canManageIntegrations, getAuthContext } from "@/lib/auth/context";
import { encryptSecret } from "@/lib/security/crypto";
import { saveMarketplaceIntegration } from "@/lib/services/marketplaceIntegrations";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  if (!canManageIntegrations(ctx)) {
    return NextResponse.json({ success: false, error: "Sem permissão para gerenciar integrações." }, { status: 403 });
  }

  try {
    const body = await req.json();
    const {
      shopId,
      partnerId,
      partnerKey,
      accessToken,
      refreshToken,
      accountName,
      defaultTaxPct,
      defaultSellerId,
    } = body;

    if (!shopId && !partnerId) {
      return NextResponse.json(
        { success: false, error: "Informe o Shop ID da loja Shopee." },
        { status: 400 }
      );
    }

    const cleanShopId = (shopId || partnerId || "SHP_STORE").toString().trim();
    const storeName = accountName?.trim() || `Loja Shopee #${cleanShopId}`;
    const parsedTax =
      defaultTaxPct === null || defaultTaxPct === "" || defaultTaxPct === undefined
        ? null
        : Math.max(0, Math.min(100, Number(defaultTaxPct)));

    const saved = await saveMarketplaceIntegration(
      { userId: ctx.userId, organizationId: ctx.organizationId },
      {
        platform: "shopee",
        account_name: storeName,
        seller_id: cleanShopId,
        access_token: (accessToken || partnerKey || "shopee_manual_store").trim(),
        refresh_token: refreshToken ? String(refreshToken).trim() : undefined,
        default_tax_pct: Number.isFinite(parsedTax as number) ? parsedTax : null,
        default_seller_id: defaultSellerId ? String(defaultSellerId).trim() : null,
        metadata: {
          partner_id: partnerId ? String(partnerId).trim() : null,
          encrypted_partner_key: partnerKey ? encryptSecret(String(partnerKey).trim()) : undefined,
          shop_id: cleanShopId,
          integrated_via: partnerKey && accessToken ? "partner_api" : "manual_or_sheet",
          custom_name_locked: Boolean(accountName?.trim()),
        },
      }
    );

    return NextResponse.json({
      success: true,
      message: `Loja da Shopee (${saved.account_name}) cadastrada com sucesso!`,
      account: saved,
    });
  } catch (err: any) {
    console.error("Erro na conexão Shopee:", err);
    return NextResponse.json(
      { success: false, error: err.message || "Falha ao conectar loja da Shopee." },
      { status: 400 }
    );
  }
}
