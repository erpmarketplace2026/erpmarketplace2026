import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getAuthContext } from "@/lib/auth/context";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import {
  fetchMercadoLivreUser,
  getMercadoLivreConfig,
  MercadoLivreOAuthError,
  refreshAccessToken,
} from "@/lib/integrations/mercadolivre/oauth";
import {
  getShopeeConfig,
  refreshShopeeAccessToken,
  ShopeeApiError,
  type ShopeeConfig,
} from "@/lib/integrations/shopee/oauth";
import { isMissingColumnError } from "@/lib/mercadolivre/tenant-scope";
import {
  buildCanonicalStoreKey,
  matchesStoreFilter,
  parseCanonicalStoreKey,
} from "@/lib/stores/store-scope";

export { buildCanonicalStoreKey, matchesStoreFilter, parseCanonicalStoreKey };

export type MarketplacePlatform = "mercadolivre" | "shopee";

/** Ownership scope of marketplace accounts: the organization (tenant), or the user when no company profile exists. */
export interface IntegrationScope {
  userId: string;
  organizationId: string | null;
}

export interface MarketplaceAccountInfo {
  id: string;
  platform: MarketplacePlatform;
  store_key: string;
  account_name: string;
  seller_id: string;
  is_active: boolean;
  connected_at: string;
  token_expires_at?: string | null;
  default_tax_pct: number | null;
  default_seller_id: string | null;
  metadata?: Record<string, any>;
  status: "online" | "expired" | "reauth_required";
}

const TABLE = "marketplace_integrations";
const PUBLIC_COLUMNS_EXTENDED =
  "id, platform, account_name, seller_id, is_active, status, created_at, token_expires_at, default_tax_pct, default_seller_id, metadata";
const PUBLIC_COLUMNS_LEGACY =
  "id, platform, account_name, seller_id, is_active, status, created_at, token_expires_at, metadata";
const TOKEN_COLUMNS =
  "id, platform, seller_id, access_token, refresh_token, token_expires_at, status, metadata";
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REFRESH_LOCK_MS = 30 * 1000;

interface TokenRow {
  id: string;
  platform: MarketplacePlatform;
  seller_id: string;
  access_token: string;
  refresh_token: string | null;
  token_expires_at: string | null;
  status: string;
  metadata?: Record<string, any> | null;
}

function applyScope<T extends { eq: Function; is: Function }>(query: T, scope: IntegrationScope): T {
  return scope.organizationId
    ? query.eq("organization_id", scope.organizationId)
    : query.eq("user_id", scope.userId);
}

async function resolveScope(scope?: IntegrationScope): Promise<IntegrationScope | null> {
  if (scope) return scope;
  const ctx = await getAuthContext();
  return ctx ? { userId: ctx.userId, organizationId: ctx.organizationId } : null;
}

export async function validateMercadoLivreToken(accessToken: string) {
  return fetchMercadoLivreUser(accessToken.trim());
}

function sanitizePublicMetadata(meta?: Record<string, any> | null): Record<string, any> {
  if (!meta || typeof meta !== "object") return {};
  const clone = { ...meta };
  delete clone.encrypted_partner_key;
  return clone;
}

function toAccountInfo(item: any): MarketplaceAccountInfo {
  const meta = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const expired = item.token_expires_at ? Date.parse(item.token_expires_at) < Date.now() : false;
  const hasAutoRefresh =
    item.platform === "mercadolivre" ||
    Boolean(meta.oauth_v2 || getShopeeConfig() || meta.encrypted_partner_key);

  const rawTax =
    item.default_tax_pct !== undefined && item.default_tax_pct !== null
      ? Number(item.default_tax_pct)
      : meta.default_tax_pct !== undefined && meta.default_tax_pct !== null
      ? Number(meta.default_tax_pct)
      : null;

  const rawSeller =
    item.default_seller_id ||
    (typeof meta.default_seller_id === "string" && meta.default_seller_id.trim()
      ? meta.default_seller_id.trim()
      : null);

  return {
    id: String(item.id),
    platform: item.platform,
    store_key: buildCanonicalStoreKey(item.platform, item.seller_id),
    account_name: String(item.account_name),
    seller_id: String(item.seller_id),
    is_active: Boolean(item.is_active),
    connected_at: String(item.created_at),
    token_expires_at: item.token_expires_at ?? null,
    default_tax_pct: rawTax !== null && Number.isFinite(rawTax) ? rawTax : null,
    default_seller_id: rawSeller,
    metadata: sanitizePublicMetadata(meta),
    status:
      item.status === "reauth_required"
        ? "reauth_required"
        : expired && !hasAutoRefresh
        ? "expired"
        : "online",
  };
}

/** Creates or updates a marketplace account. Tokens are always encrypted at rest. */
export async function saveMarketplaceIntegration(
  scope: IntegrationScope,
  params: {
    platform: MarketplacePlatform;
    account_name: string;
    seller_id: string;
    access_token: string;
    refresh_token?: string;
    token_expires_at?: string;
    scopes?: string;
    default_tax_pct?: number | null;
    default_seller_id?: string | null;
    metadata?: Record<string, any>;
  }
) {
  const admin = createSupabaseAdminClient();
  const now = new Date().toISOString();

  const { data: existing } = await applyScope(
    admin
      .from(TABLE)
      .select("id, account_name, metadata")
      .eq("platform", params.platform)
      .eq("seller_id", params.seller_id),
    scope
  ).maybeSingle();

  const prevMeta =
    existing?.metadata && typeof existing.metadata === "object"
      ? (existing.metadata as Record<string, any>)
      : {};

  // Preserva apelido amigável já personalizado pelo usuário em reconexões OAuth
  const resolvedAccountName =
    existing?.account_name && prevMeta.custom_name_locked
      ? String(existing.account_name)
      : params.account_name;

  const mergedMetadata: Record<string, any> = {
    ...prevMeta,
    ...(params.metadata ?? {}),
  };

  if (params.default_tax_pct !== undefined) {
    mergedMetadata.default_tax_pct = params.default_tax_pct;
  }
  if (params.default_seller_id !== undefined) {
    mergedMetadata.default_seller_id = params.default_seller_id;
  }

  const baseRecord: Record<string, unknown> = {
    user_id: scope.userId,
    organization_id: scope.organizationId,
    platform: params.platform,
    account_name: resolvedAccountName,
    seller_id: params.seller_id,
    access_token: encryptSecret(params.access_token),
    refresh_token: params.refresh_token ? encryptSecret(params.refresh_token) : null,
    token_expires_at: params.token_expires_at ?? null,
    scopes: params.scopes ?? null,
    metadata: mergedMetadata,
    is_active: true,
    status: "active",
    last_error: null,
    refresh_lock_until: null,
    last_refreshed_at: now,
    updated_at: now,
  };

  const extendedRecord: Record<string, unknown> = {
    ...baseRecord,
    ...(params.default_tax_pct !== undefined ? { default_tax_pct: params.default_tax_pct } : {}),
    ...(params.default_seller_id !== undefined
      ? { default_seller_id: params.default_seller_id }
      : {}),
  };

  let res: { data: any; error: any } = existing
    ? await admin
        .from(TABLE)
        .update(extendedRecord)
        .eq("id", existing.id)
        .select(PUBLIC_COLUMNS_EXTENDED)
        .single()
    : await admin.from(TABLE).insert(extendedRecord).select(PUBLIC_COLUMNS_EXTENDED).single();

  if (res.error && isMissingColumnError(res.error)) {
    res = existing
      ? await admin
          .from(TABLE)
          .update(baseRecord)
          .eq("id", existing.id)
          .select(PUBLIC_COLUMNS_LEGACY)
          .single()
      : await admin.from(TABLE).insert(baseRecord).select(PUBLIC_COLUMNS_LEGACY).single();
  }

  if (res.error || !res.data) {
    console.error("[Integrations] Falha ao salvar integração:", res.error?.message);
    throw new Error("Não foi possível salvar a conta conectada. Verifique se a migration foi aplicada.");
  }

  return toAccountInfo(res.data);
}

/**
 * Atualiza apelido amigável da loja, alíquota de imposto padrão (%) e vendedor/sócio padrão de repasse,
 * propagando o novo nome da loja de forma segura para anúncios e pedidos vinculados àquele `seller_id`.
 */
export async function updateMarketplaceAccountSettings(
  scope: IntegrationScope,
  params: {
    integrationId: string;
    accountName?: string;
    defaultTaxPct?: number | null;
    defaultSellerId?: string | null;
  }
): Promise<MarketplaceAccountInfo> {
  const admin = createSupabaseAdminClient();
  const { data: current, error: findErr } = await applyScope(
    admin.from(TABLE).select("id, platform, seller_id, account_name, metadata").eq("id", params.integrationId),
    scope
  ).maybeSingle();

  if (findErr || !current) {
    throw new Error("Loja não encontrada ou sem permissão.");
  }

  const prevMeta =
    current.metadata && typeof current.metadata === "object"
      ? (current.metadata as Record<string, any>)
      : {};

  const nextAccountName =
    params.accountName && params.accountName.trim().length > 0
      ? params.accountName.trim()
      : String(current.account_name);

  const nextMeta: Record<string, any> = {
    ...prevMeta,
    ...(params.accountName && params.accountName.trim() !== current.account_name
      ? { custom_name_locked: true }
      : {}),
    ...(params.defaultTaxPct !== undefined ? { default_tax_pct: params.defaultTaxPct } : {}),
    ...(params.defaultSellerId !== undefined ? { default_seller_id: params.defaultSellerId } : {}),
  };

  const nowIso = new Date().toISOString();
  const basePatch: Record<string, unknown> = {
    account_name: nextAccountName,
    metadata: nextMeta,
    updated_at: nowIso,
  };

  const extendedPatch: Record<string, unknown> = {
    ...basePatch,
    ...(params.defaultTaxPct !== undefined ? { default_tax_pct: params.defaultTaxPct } : {}),
    ...(params.defaultSellerId !== undefined ? { default_seller_id: params.defaultSellerId } : {}),
  };

  let upd: { data: any; error: any } = await admin
    .from(TABLE)
    .update(extendedPatch)
    .eq("id", current.id)
    .select(PUBLIC_COLUMNS_EXTENDED)
    .single();

  if (upd.error && isMissingColumnError(upd.error)) {
    upd = await admin
      .from(TABLE)
      .update(basePatch)
      .eq("id", current.id)
      .select(PUBLIC_COLUMNS_LEGACY)
      .single();
  }

  if (upd.error || !upd.data) {
    throw new Error(upd.error?.message || "Falha ao atualizar configurações da loja.");
  }

  // Propaga o apelido amigável atualizado nas tabelas espelho sem alterar nenhum valor financeiro
  if (nextAccountName !== current.account_name) {
    const sellerIdStr = String(current.seller_id);
    if (current.platform === "mercadolivre") {
      await applyScope(
        admin.from("ml_sales_orders").update({ store_name: nextAccountName }).eq("ml_seller_id", sellerIdStr),
        scope
      );
    } else if (current.platform === "shopee") {
      await applyScope(
        admin.from("shopee_sales_orders").update({ store_name: nextAccountName }).eq("shop_id", sellerIdStr),
        scope
      ).then(
        () => null,
        () => null
      );
    }

    await admin
      .from("my_listings")
      .update({ store_name: nextAccountName })
      .eq("user_id", scope.userId)
      .eq("platform", current.platform)
      .eq("seller_id", sellerIdStr)
      .then(
        () => null,
        () => null
      );
  }

  return toAccountInfo(upd.data);
}

/** Lists accounts of the tenant without ever returning tokens. */
export async function getMarketplaceIntegrations(
  scope: IntegrationScope
): Promise<MarketplaceAccountInfo[]> {
  const admin = createSupabaseAdminClient();

  let res: { data: any; error: any } = await applyScope(
    admin
      .from(TABLE)
      .select(PUBLIC_COLUMNS_EXTENDED)
      .or("is_active.eq.true,status.eq.reauth_required"),
    scope
  ).order("created_at", { ascending: true });

  if (res.error && isMissingColumnError(res.error)) {
    res = await applyScope(
      admin
        .from(TABLE)
        .select(PUBLIC_COLUMNS_LEGACY)
        .or("is_active.eq.true,status.eq.reauth_required"),
      scope
    ).order("created_at", { ascending: true });
  }

  if (res.error) {
    console.error("[Integrations] Falha ao listar integrações:", res.error.message);
    return [];
  }
  return (res.data ?? []).map(toAccountInfo);
}

export function resolveAccountShopeeConfig(metadata?: Record<string, any> | null): ShopeeConfig | null {
  const envCfg = getShopeeConfig();
  if (envCfg) return envCfg;

  const rawPartnerId = metadata?.partner_id ? Number(metadata.partner_id) : NaN;
  const encKey = typeof metadata?.encrypted_partner_key === "string" ? metadata.encrypted_partner_key : "";
  if (!Number.isFinite(rawPartnerId) || rawPartnerId <= 0 || !encKey) return null;

  try {
    const partnerKey = decryptSecret(encKey);
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
    return {
      partnerId: rawPartnerId,
      partnerKey,
      redirectUri: `${appUrl}/api/integrations/shopee/callback`,
      apiBase: "https://partner.shopeemobile.com",
    };
  } catch {
    return null;
  }
}

/**
 * Returns a valid access token for internal ERP use. Mercado Livre tokens (6h) and Shopee OAuth V2
 * tokens (4h) are refreshed automatically a few minutes before expiry, exactly like Bling/Tiny do.
 */
export async function getActiveMarketplaceToken(
  platform: MarketplacePlatform,
  scope?: IntegrationScope,
  sellerId?: string
): Promise<string | null> {
  const resolved = await resolveScope(scope);
  if (!resolved) return null;

  let query = applyScope(
    createSupabaseAdminClient()
      .from(TABLE)
      .select(TOKEN_COLUMNS)
      .eq("platform", platform)
      .eq("is_active", true)
      .eq("status", "active"),
    resolved
  );
  if (sellerId) query = query.eq("seller_id", sellerId);

  const { data } = await query.order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;

  const row = data as TokenRow;
  const expiresAt = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;

  if (platform === "mercadolivre") {
    if (expiresAt - Date.now() > REFRESH_MARGIN_MS) return decryptSecret(row.access_token);
    return refreshMercadoLivreIntegration(row.id);
  }

  if (platform === "shopee") {
    if (!row.token_expires_at || expiresAt - Date.now() > REFRESH_MARGIN_MS) {
      return decryptSecret(row.access_token);
    }
    if (row.refresh_token) {
      return refreshShopeeIntegration(row.id);
    }
    return decryptSecret(row.access_token);
  }

  return decryptSecret(row.access_token);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function refreshMercadoLivreIntegration(integrationId: string): Promise<string | null> {
  const config = getMercadoLivreConfig();
  if (!config) throw new Error("Integração Mercado Livre não configurada no servidor (ML_CLIENT_ID / ML_CLIENT_SECRET).");

  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  const { data: locked } = await admin
    .from(TABLE)
    .update({ refresh_lock_until: new Date(Date.now() + REFRESH_LOCK_MS).toISOString() })
    .eq("id", integrationId)
    .eq("status", "active")
    .or(`refresh_lock_until.is.null,refresh_lock_until.lt."${nowIso}"`)
    .select(TOKEN_COLUMNS)
    .maybeSingle();

  if (!locked) {
    for (let attempt = 0; attempt < 8; attempt++) {
      await sleep(750);
      const { data: row } = await admin
        .from(TABLE)
        .select(`${TOKEN_COLUMNS}, refresh_lock_until`)
        .eq("id", integrationId)
        .maybeSingle();

      if (!row || row.status !== "active") return null;

      const expMs = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;
      const lockReleased =
        !row.refresh_lock_until || Date.parse(String(row.refresh_lock_until)) < Date.now();

      if (expMs > Date.now() + 10_000) {
        return decryptSecret(row.access_token);
      }
      if (lockReleased && attempt >= 2) {
        break;
      }
    }
    return null;
  }

  const row = locked as TokenRow;
  if (!row.refresh_token) {
    await markReauthRequired(integrationId, "Refresh token ausente.");
    return null;
  }

  try {
    const tokens = await refreshAccessToken(config, decryptSecret(row.refresh_token));
    const now = new Date();
    await admin
      .from(TABLE)
      .update({
        access_token: encryptSecret(tokens.access_token),
        refresh_token: encryptSecret(tokens.refresh_token),
        token_expires_at: new Date(now.getTime() + tokens.expires_in * 1000).toISOString(),
        scopes: tokens.scope ?? null,
        last_refreshed_at: now.toISOString(),
        refresh_lock_until: null,
        last_error: null,
        updated_at: now.toISOString(),
      })
      .eq("id", integrationId);
    return tokens.access_token;
  } catch (err) {
    const isPermanent =
      err instanceof MercadoLivreOAuthError &&
      (err.code === "invalid_grant" || err.status === 400 || err.status === 401);
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    console.error(`[Integrations] Falha ao renovar token ML (${integrationId}):`, message);

    if (isPermanent) {
      await markReauthRequired(integrationId, message);
    } else {
      await admin.from(TABLE).update({ refresh_lock_until: null, last_error: message }).eq("id", integrationId);
    }
    return null;
  }
}

export async function refreshShopeeIntegration(integrationId: string): Promise<string | null> {
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  const { data: locked } = await admin
    .from(TABLE)
    .update({ refresh_lock_until: new Date(Date.now() + REFRESH_LOCK_MS).toISOString() })
    .eq("id", integrationId)
    .eq("status", "active")
    .or(`refresh_lock_until.is.null,refresh_lock_until.lt."${nowIso}"`)
    .select(TOKEN_COLUMNS)
    .maybeSingle();

  if (!locked) return null;
  const row = locked as TokenRow;
  const config = resolveAccountShopeeConfig(row.metadata);
  if (!config || !row.refresh_token) {
    await admin.from(TABLE).update({ refresh_lock_until: null }).eq("id", integrationId);
    return row.access_token ? decryptSecret(row.access_token) : null;
  }

  try {
    const tokens = await refreshShopeeAccessToken(config, decryptSecret(row.refresh_token), row.seller_id);
    const now = new Date();
    await admin
      .from(TABLE)
      .update({
        access_token: encryptSecret(tokens.access_token),
        refresh_token: encryptSecret(tokens.refresh_token),
        token_expires_at: new Date(now.getTime() + tokens.expire_in * 1000).toISOString(),
        last_refreshed_at: now.toISOString(),
        refresh_lock_until: null,
        last_error: null,
        updated_at: now.toISOString(),
      })
      .eq("id", integrationId);
    return tokens.access_token;
  } catch (err) {
    const isPermanent = err instanceof ShopeeApiError && (err.status === 401 || err.status === 403);
    const message = err instanceof Error ? err.message : "Erro ao renovar token Shopee";
    if (isPermanent) {
      await markReauthRequired(integrationId, message);
    } else {
      await admin.from(TABLE).update({ refresh_lock_until: null, last_error: message }).eq("id", integrationId);
    }
    return null;
  }
}

export async function markReauthRequired(integrationId: string, reason: string) {
  await createSupabaseAdminClient()
    .from(TABLE)
    .update({ status: "reauth_required", refresh_lock_until: null, last_error: reason })
    .eq("id", integrationId);
}

/** Proactive refresh (cron): keeps refresh tokens alive and access tokens warm. */
export async function refreshExpiringMercadoLivreTokens(withinMs = 60 * 60 * 1000) {
  const { data } = await createSupabaseAdminClient()
    .from(TABLE)
    .select("id, platform")
    .in("platform", ["mercadolivre", "shopee"])
    .eq("is_active", true)
    .eq("status", "active")
    .lt("token_expires_at", new Date(Date.now() + withinMs).toISOString());

  let refreshed = 0;
  let failed = 0;
  for (const row of data ?? []) {
    const ok =
      row.platform === "shopee"
        ? await refreshShopeeIntegration(row.id)
        : await refreshMercadoLivreIntegration(row.id);
    ok ? refreshed++ : failed++;
  }
  return { total: data?.length ?? 0, refreshed, failed };
}

/** Removes the account and its tokens. */
export async function disconnectMarketplaceAccount(
  scope: IntegrationScope,
  params: { platform: MarketplacePlatform; integrationId?: string; sellerId?: string }
) {
  let query = applyScope(createSupabaseAdminClient().from(TABLE).delete().eq("platform", params.platform), scope);
  if (params.integrationId) query = query.eq("id", params.integrationId);
  if (params.sellerId) query = query.eq("seller_id", params.sellerId);

  const { error } = await query;
  if (error) throw new Error("Falha ao desconectar a conta.");
  return { success: true };
}

export async function logIntegrationAudit(
  scope: IntegrationScope,
  eventType: string,
  details: Record<string, unknown>,
  request?: { ip?: string | null; userAgent?: string | null }
) {
  try {
    await createSupabaseAdminClient().from("auth_audit_logs").insert({
      organization_id: scope.organizationId,
      user_id: scope.userId,
      event_type: eventType,
      ip_address: request?.ip ?? null,
      user_agent: request?.userAgent ?? null,
      details,
    });
  } catch {
    // Audit failures must never break the main flow
  }
}
