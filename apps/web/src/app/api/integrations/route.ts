import { NextRequest, NextResponse } from "next/server";
import { canManageIntegrations, getAuthContext } from "@/lib/auth/context";
import { getMercadoLivreConfig } from "@/lib/integrations/mercadolivre/oauth";
import { getShopeeConfig } from "@/lib/integrations/shopee/oauth";
import {
  getMarketplaceIntegrations,
  logIntegrationAudit,
  updateMarketplaceAccountSettings,
} from "@/lib/services/marketplaceIntegrations";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });

  try {
    const integrations = await getMarketplaceIntegrations({
      userId: ctx.userId,
      organizationId: ctx.organizationId,
    });
    const mlAccounts = integrations.filter((i) => i.platform === "mercadolivre");
    const shopeeAccounts = integrations.filter((i) => i.platform === "shopee");
    const firstShopee = shopeeAccounts[0];

    return NextResponse.json({
      success: true,
      mercadolivre: {
        connected: mlAccounts.some((a) => a.status === "online"),
        oauthConfigured: Boolean(getMercadoLivreConfig()),
        accounts: mlAccounts,
      },
      shopee: {
        connected: shopeeAccounts.some((a) => a.status === "online"),
        oauthConfigured: Boolean(getShopeeConfig()),
        accounts: shopeeAccounts,
        ...(firstShopee ?? { platform: "shopee" }),
      },
      all: integrations,
    });
  } catch {
    return NextResponse.json({ success: false, error: "Falha ao carregar integrações." }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  if (!canManageIntegrations(ctx)) {
    return NextResponse.json({ success: false, error: "Sem permissão para gerenciar lojas." }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { integrationId, accountName, defaultTaxPct, defaultSellerId } = body ?? {};
    if (!integrationId || typeof integrationId !== "string") {
      return NextResponse.json({ success: false, error: "ID da integração é obrigatório." }, { status: 400 });
    }

    const parsedTax =
      defaultTaxPct === null || defaultTaxPct === "" || defaultTaxPct === undefined
        ? null
        : Math.max(0, Math.min(100, Number(defaultTaxPct)));

    const scope = { userId: ctx.userId, organizationId: ctx.organizationId };
    const updated = await updateMarketplaceAccountSettings(scope, {
      integrationId,
      accountName: typeof accountName === "string" ? accountName : undefined,
      defaultTaxPct: Number.isFinite(parsedTax as number) ? parsedTax : null,
      defaultSellerId:
        defaultSellerId === null || defaultSellerId === ""
          ? null
          : typeof defaultSellerId === "string"
          ? defaultSellerId
          : undefined,
    });

    await logIntegrationAudit(scope, "marketplace_settings_updated", {
      integrationId,
      accountName: updated.account_name,
      defaultTaxPct: updated.default_tax_pct,
    });

    return NextResponse.json({ success: true, account: updated });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erro ao salvar configurações da loja.";
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
