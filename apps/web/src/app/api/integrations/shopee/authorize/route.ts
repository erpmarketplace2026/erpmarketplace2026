import { NextRequest, NextResponse } from "next/server";
import { canManageIntegrations, getAuthContext } from "@/lib/auth/context";
import { encryptSecret, randomToken } from "@/lib/security/crypto";
import { buildShopeeAuthorizationUrl, getShopeeConfig } from "@/lib/integrations/shopee/oauth";

export const dynamic = "force-dynamic";

const SHOPEE_OAUTH_COOKIE = "shopee_oauth_tx";
const SHOPEE_OAUTH_TTL_SECONDS = 10 * 60;

export async function GET(req: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.redirect(new URL("/login?redirect=/configuracoes", req.url));

  const redirectSettings = (errorCode: string) => {
    const url = new URL("/configuracoes", req.url);
    url.searchParams.set("tab", "marketplaces");
    url.searchParams.set("error", errorCode);
    return NextResponse.redirect(url);
  };

  if (!canManageIntegrations(ctx)) return redirectSettings("sem_permissao");

  const config = getShopeeConfig();
  if (!config) return redirectSettings("shopee_nao_configurada");

  const state = randomToken(32);
  const cookieValue = encryptSecret(
    JSON.stringify({
      state,
      uid: ctx.userId,
      exp: Date.now() + SHOPEE_OAUTH_TTL_SECONDS * 1000,
    })
  );

  const res = NextResponse.redirect(buildShopeeAuthorizationUrl(config, state));
  res.cookies.set(SHOPEE_OAUTH_COOKIE, cookieValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/integrations/shopee",
    maxAge: SHOPEE_OAUTH_TTL_SECONDS,
  });
  return res;
}
