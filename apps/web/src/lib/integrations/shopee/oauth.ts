import crypto from "node:crypto";

export interface ShopeeConfig {
  partnerId: number;
  partnerKey: string;
  redirectUri: string;
  apiBase: string;
}

export interface ShopeeTokenResponse {
  access_token: string;
  refresh_token: string;
  expire_in: number;
  shop_id_list?: number[];
  merchant_id_list?: number[];
}

export interface ShopeeShopProfile {
  shop_id: string;
  shop_name: string;
  region: string;
  status: string;
}

export class ShopeeApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = "ShopeeApiError";
  }
}

export function getShopeeConfig(): ShopeeConfig | null {
  const rawPartnerId = process.env.SHOPEE_PARTNER_ID?.trim();
  const partnerKey = process.env.SHOPEE_PARTNER_KEY?.trim();
  if (!rawPartnerId || !partnerKey) return null;

  const partnerId = Number(rawPartnerId);
  if (!Number.isFinite(partnerId) || partnerId <= 0) return null;

  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const redirectUri =
    process.env.SHOPEE_REDIRECT_URI?.trim() ||
    `${appUrl}/api/integrations/shopee/callback`;

  const isSandbox = process.env.SHOPEE_SANDBOX === "true";
  const apiBase = isSandbox
    ? "https://partner.test-stable.shopeemobile.com"
    : "https://partner.shopeemobile.com";

  return {
    partnerId,
    partnerKey,
    redirectUri,
    apiBase,
  };
}

/**
 * Assinatura oficial HMAC-SHA256 do Shopee Open Platform V2:
 * - Public/Auth APIs: partner_id + api_path + timestamp
 * - Shop APIs: partner_id + api_path + timestamp + access_token + shop_id
 */
export function signShopeeV2Request(params: {
  partnerId: number | string;
  partnerKey: string;
  apiPath: string;
  timestamp: number;
  accessToken?: string;
  shopId?: string | number;
}): string {
  const base =
    params.accessToken && params.shopId !== undefined
      ? `${params.partnerId}${params.apiPath}${params.timestamp}${params.accessToken}${params.shopId}`
      : `${params.partnerId}${params.apiPath}${params.timestamp}`;

  return crypto.createHmac("sha256", params.partnerKey).update(base).digest("hex");
}

export function buildShopeeAuthorizationUrl(
  config: ShopeeConfig,
  state: string
): string {
  const apiPath = "/api/v2/shop/auth_partner";
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeV2Request({
    partnerId: config.partnerId,
    partnerKey: config.partnerKey,
    apiPath,
    timestamp,
  });

  const callbackWithState = new URL(config.redirectUri);
  callbackWithState.searchParams.set("state", state);

  const authUrl = new URL(`${config.apiBase}${apiPath}`);
  authUrl.searchParams.set("partner_id", String(config.partnerId));
  authUrl.searchParams.set("timestamp", String(timestamp));
  authUrl.searchParams.set("sign", sign);
  authUrl.searchParams.set("redirect", callbackWithState.toString());

  return authUrl.toString();
}

export async function exchangeShopeeAuthorizationCode(
  config: ShopeeConfig,
  code: string,
  shopId: string | number
): Promise<ShopeeTokenResponse> {
  const apiPath = "/api/v2/auth/token/get";
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeV2Request({
    partnerId: config.partnerId,
    partnerKey: config.partnerKey,
    apiPath,
    timestamp,
  });

  const url = `${config.apiBase}${apiPath}?partner_id=${config.partnerId}&timestamp=${timestamp}&sign=${sign}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      shop_id: Number(shopId),
      partner_id: config.partnerId,
    }),
    cache: "no-store",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throw new ShopeeApiError(
      data?.message || "Falha ao trocar código de autorização na Shopee.",
      data?.error || "token_exchange_failed",
      res.status || 400
    );
  }

  return {
    access_token: String(data.access_token),
    refresh_token: String(data.refresh_token),
    expire_in: Number(data.expire_in || 14400),
    shop_id_list: Array.isArray(data.shop_id_list) ? data.shop_id_list : undefined,
  };
}

export async function refreshShopeeAccessToken(
  config: ShopeeConfig,
  refreshToken: string,
  shopId: string | number
): Promise<ShopeeTokenResponse> {
  const apiPath = "/api/v2/auth/access_token/get";
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeV2Request({
    partnerId: config.partnerId,
    partnerKey: config.partnerKey,
    apiPath,
    timestamp,
  });

  const url = `${config.apiBase}${apiPath}?partner_id=${config.partnerId}&timestamp=${timestamp}&sign=${sign}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      refresh_token: refreshToken,
      shop_id: Number(shopId),
      partner_id: config.partnerId,
    }),
    cache: "no-store",
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throw new ShopeeApiError(
      data?.message || "Falha ao renovar access_token na Shopee.",
      data?.error || "refresh_failed",
      res.status || 400
    );
  }

  return {
    access_token: String(data.access_token),
    refresh_token: String(data.refresh_token),
    expire_in: Number(data.expire_in || 14400),
  };
}

export async function shopeeShopGet<T = Record<string, unknown>>(params: {
  config: ShopeeConfig;
  apiPath: string;
  accessToken: string;
  shopId: string | number;
  query?: Record<string, string | number | boolean | undefined>;
}): Promise<{ ok: boolean; status: number; data: T | null; errorCode?: string; message?: string }> {
  const timestamp = Math.floor(Date.now() / 1000);
  const sign = signShopeeV2Request({
    partnerId: params.config.partnerId,
    partnerKey: params.config.partnerKey,
    apiPath: params.apiPath,
    timestamp,
    accessToken: params.accessToken,
    shopId: params.shopId,
  });

  const url = new URL(`${params.config.apiBase}${params.apiPath}`);
  url.searchParams.set("partner_id", String(params.config.partnerId));
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("access_token", params.accessToken);
  url.searchParams.set("shop_id", String(params.shopId));
  url.searchParams.set("sign", sign);

  for (const [k, v] of Object.entries(params.query ?? {})) {
    if (v !== undefined && v !== null && String(v) !== "") {
      url.searchParams.set(k, String(v));
    }
  }

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });

  const payload = await res.json().catch(() => null);
  const errCode = payload?.error ? String(payload.error) : "";
  if (!res.ok || errCode) {
    return {
      ok: false,
      status: res.status,
      data: null,
      errorCode: errCode || `http_${res.status}`,
      message: payload?.message ? String(payload.message) : undefined,
    };
  }

  return {
    ok: true,
    status: res.status,
    data: (payload?.response ?? payload) as T,
  };
}

export async function fetchShopeeShopProfile(
  config: ShopeeConfig,
  accessToken: string,
  shopId: string | number
): Promise<ShopeeShopProfile> {
  const res = await shopeeShopGet<{
    shop_name?: string;
    region?: string;
    status?: string;
  }>({
    config,
    apiPath: "/api/v2/shop/get_shop_info",
    accessToken,
    shopId,
  });

  if (!res.ok || !res.data) {
    throw new ShopeeApiError(
      res.message || "Não foi possível consultar dados da loja na Shopee.",
      res.errorCode || "shop_info_failed",
      res.status || 400
    );
  }

  return {
    shop_id: String(shopId),
    shop_name: String(res.data.shop_name || `Loja Shopee #${shopId}`),
    region: String(res.data.region || "BR"),
    status: String(res.data.status || "NORMAL"),
  };
}
