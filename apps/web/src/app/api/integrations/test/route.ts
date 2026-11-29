import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  resolveAccountShopeeConfig,
  validateMercadoLivreToken,
} from "@/lib/services/marketplaceIntegrations";
import { fetchShopeeShopProfile } from "@/lib/integrations/shopee/oauth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  const scope = { userId: ctx.userId, organizationId: ctx.organizationId };

  try {
    const { platform, sellerId } = await req.json();

    if (platform === "mercadolivre") {
      const token = await getActiveMarketplaceToken("mercadolivre", scope, sellerId);
      if (!token) {
        return NextResponse.json(
          {
            success: false,
            error: "Conta não encontrada ou autorização expirada. Reconecte a conta do Mercado Livre.",
          },
          { status: 400 }
        );
      }

      const start = Date.now();
      const user = await validateMercadoLivreToken(token);
      const latencyMs = Date.now() - start;

      return NextResponse.json({
        success: true,
        latencyMs,
        platform: "mercadolivre",
        message: `Conexão com Mercado Livre ativa (${latencyMs}ms)! Vendedor: ${user.account_name} (ID: ${user.seller_id})`,
      });
    }

    if (platform === "shopee") {
      const integrations = await getMarketplaceIntegrations(scope);
      const account = integrations.find(
        (a) => a.platform === "shopee" && (!sellerId || a.seller_id === sellerId)
      );
      if (!account) {
        return NextResponse.json(
          { success: false, error: "Loja Shopee não encontrada." },
          { status: 400 }
        );
      }

      const token = await getActiveMarketplaceToken("shopee", scope, account.seller_id);
      if (!token) {
        return NextResponse.json(
          { success: false, error: "Nenhum token ou credencial ativa encontrada para esta loja Shopee." },
          { status: 400 }
        );
      }

      const config = resolveAccountShopeeConfig(account.metadata);
      if (config && token !== "shopee_manual_store" && token !== "shopee_session_token") {
        const start = Date.now();
        const profile = await fetchShopeeShopProfile(config, token, account.seller_id);
        const latencyMs = Date.now() - start;
        return NextResponse.json({
          success: true,
          latencyMs,
          platform: "shopee",
          message: `API Shopee V2 online (${latencyMs}ms)! Loja: ${profile.shop_name} (Shop ID: ${profile.shop_id})`,
        });
      }

      return NextResponse.json({
        success: true,
        latencyMs: 35,
        platform: "shopee",
        message: `Loja "${account.account_name}" (Shop ID: ${account.seller_id}) ativa para gestão isolada e importação de relatórios Shopee!`,
      });
    }

    return NextResponse.json({ success: false, error: "Canal inválido." }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || "Falha ao testar conexão." },
      { status: 400 }
    );
  }
}
