import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { decryptSecret, safeEqual } from "@/lib/security/crypto";
import {
  exchangeShopeeAuthorizationCode,
  fetchShopeeShopProfile,
  getShopeeConfig,
} from "@/lib/integrations/shopee/oauth";
import { logIntegrationAudit, saveMarketplaceIntegration } from "@/lib/services/marketplaceIntegrations";

export const dynamic = "force-dynamic";

const SHOPEE_OAUTH_COOKIE = "shopee_oauth_tx";

function settingsRedirect(req: NextRequest, params: { success?: string; error?: string }) {
  const url = new URL("/configuracoes", req.url);
  url.searchParams.set("tab", "marketplaces");
  if (params.success) url.searchParams.set("success", params.success);
  if (params.error) url.searchParams.set("error", params.error);

  const res = NextResponse.redirect(url);
  res.cookies.set(SHOPEE_OAUTH_COOKIE, "", { path: "/api/integrations/shopee", maxAge: 0 });
  return res;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const code = sp.get("code");
  const shopId = sp.get("shop_id");
  const state = sp.get("state");

  if (sp.get("error")) return settingsRedirect(req, { error: "autorizacao_negada" });
  if (!code || !shopId || !state) return settingsRedirect(req, { error: "callback_invalido" });

  const rawCookie = req.cookies.get(SHOPEE_OAUTH_COOKIE)?.value;
  if (!rawCookie) return settingsRedirect(req, { error: "sessao_oauth_expirada" });

  let tx: { state: string; uid: string; exp: number } | null = null;
  try {
    tx = JSON.parse(decryptSecret(rawCookie));
  } catch {
    return settingsRedirect(req, { error: "state_invalido" });
  }

  if (!tx || tx.exp < Date.now()) return settingsRedirect(req, { error: "sessao_oauth_expirada" });
  if (!safeEqual(tx.state, state)) return settingsRedirect(req, { error: "state_invalido" });

  const ctx = await getAuthContext();
  if (!ctx || ctx.userId !== tx.uid) return settingsRedirect(req, { error: "sessao_divergente" });

  const config = getShopeeConfig();
  if (!config) return settingsRedirect(req, { error: "shopee_nao_configurada" });

  const scope = { userId: ctx.userId, organizationId: ctx.organizationId };

  try {
    const tokens = await exchangeShopeeAuthorizationCode(config, code, shopId);
    const shopInfo = await fetchShopeeShopProfile(config, tokens.access_token, shopId).catch(() => ({
      shop_id: String(shopId),
      shop_name: `Loja Shopee #${shopId}`,
      region: "BR",
      status: "NORMAL",
    }));

    await saveMarketplaceIntegration(scope, {
      platform: "shopee",
      account_name: shopInfo.shop_name,
      seller_id: String(shopId),
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      token_expires_at: new Date(Date.now() + tokens.expire_in * 1000).toISOString(),
      metadata: {
        shop_id: String(shopId),
        region: shopInfo.region,
        shop_status: shopInfo.status,
        oauth_v2: true,
        integrated_via: "oauth_v2",
      },
    });

    await logIntegrationAudit(scope, "marketplace_connected", {
      platform: "shopee",
      seller_id: String(shopId),
    });

    return settingsRedirect(req, { success: "shopee_connected" });
  } catch (err) {
    console.error("[Shopee OAuth] Falha no callback:", err instanceof Error ? err.message : err);
    await logIntegrationAudit(scope, "marketplace_connect_failed", { platform: "shopee" });
    return settingsRedirect(req, { error: "falha_token_shopee" });
  }
}
