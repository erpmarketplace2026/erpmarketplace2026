import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
} from "@/lib/services/marketplaceIntegrations";
import {
  detectFreightIntent,
  extractBuyerFirstName,
} from "@/lib/perguntas/cep-and-freight";
import type { MlQuestionDto, MlQuestionItemContextDto } from "@/lib/perguntas/perguntas-client";

export const dynamic = "force-dynamic";

const ML_API_BASE = "https://api.mercadolibre.com";
const OVERDUE_THRESHOLD_MS = 60 * 60 * 1000; // > 1 hora sem resposta = atrasada
const RECENT_UNANSWERED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias (espelha o painel "A responder" do ML)
const BUYER_CACHE_TTL_MS = 30 * 60 * 1000;
interface ResolvedBuyerIdentity {
  realFullName: string | null;
  nickname: string | null;
}

const buyerNameCache = new Map<
  string,
  { identity: ResolvedBuyerIdentity; expiresAt: number }
>();

async function resolveBuyerIdentity(
  buyerId: number | null,
  token: string
): Promise<ResolvedBuyerIdentity> {
  if (!buyerId || !Number.isFinite(buyerId)) {
    return { realFullName: null, nickname: null };
  }
  const key = String(buyerId);
  const cached = buyerNameCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.identity;
  }

  try {
    const res = await fetch(`${ML_API_BASE}/users/${encodeURIComponent(key)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      const realFull =
        [json?.first_name, json?.last_name].filter(Boolean).join(" ").trim() ||
        null;
      const nick = json?.nickname ? String(json.nickname).trim() : null;
      const identity: ResolvedBuyerIdentity = {
        realFullName: realFull,
        nickname: nick,
      };
      buyerNameCache.set(key, {
        identity,
        expiresAt: Date.now() + BUYER_CACHE_TTL_MS,
      });
      return identity;
    }
  } catch {
    // Silencioso
  }
  return { realFullName: null, nickname: null };
}

export async function GET(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const sp = request.nextUrl.searchParams;
  const statusParam = (sp.get("status") || "UNANSWERED").toUpperCase();
  const sellerFilter = sp.get("sellerId")?.trim() || "all";
  const includeOld = sp.get("includeOld") === "true";
  const limitParam = Math.min(50, Math.max(5, Number(sp.get("limit") || 50) || 50));

  try {
    const scope = { userId: auth.userId, organizationId: auth.organizationId };
    const allIntegrations = await getMarketplaceIntegrations(scope);
    const mlAccounts = allIntegrations.filter((a) => a.platform === "mercadolivre");

    const targetAccounts = mlAccounts.filter(
      (a) =>
        a.is_active &&
        (sellerFilter === "all" || String(a.seller_id) === sellerFilter)
    );

    const rawQuestions: Array<{
      sellerId: string;
      storeName: string;
      token: string;
      raw: any;
    }> = [];
    const errors: Array<{ sellerId: string; accountName: string; message: string }> = [];
    let hiddenDeletedCount = 0;
    let hiddenOldCount = 0;
    const nowMs = Date.now();

    await Promise.all(
      targetAccounts.map(async (acc) => {
        const token = await getActiveMarketplaceToken(
          "mercadolivre",
          scope,
          acc.seller_id
        ).catch(() => null);

        if (!token) {
          errors.push({
            sellerId: acc.seller_id,
            accountName: acc.account_name,
            message: "Token OAuth expirado ou indisponível. Reconecte a loja em Configurações.",
          });
          return;
        }

        // Busca sempre DESC (mais recentes primeiro) para nunca perder perguntas novas quando há histórico antigo
        const qs = new URLSearchParams({
          seller_id: acc.seller_id,
          api_version: "4",
          limit: String(limitParam),
          sort_fields: "date_created",
          sort_types: "DESC",
        });
        if (statusParam === "UNANSWERED" || statusParam === "ANSWERED") {
          qs.set("status", statusParam);
        }

        try {
          const res = await fetch(
            `${ML_API_BASE}/questions/search?${qs.toString()}`,
            {
              method: "GET",
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: "application/json",
              },
              cache: "no-store",
            }
          );

          if (!res.ok) {
            const errJson = await res.json().catch(() => null);
            errors.push({
              sellerId: acc.seller_id,
              accountName: acc.account_name,
              message:
                errJson?.message || `API ML retornou status ${res.status} ao buscar perguntas.`,
            });
            return;
          }

          const data = await res.json().catch(() => null);
          const list = Array.isArray(data?.questions) ? data.questions : [];
          for (const q of list) {
            // Sempre oculta perguntas removidas do anúncio (o ML retorna mesmo com status=UNANSWERED)
            if (q?.deleted_from_listing === true) {
              hiddenDeletedCount += 1;
              continue;
            }
            // Para "Sem Resposta", filtra os últimos 30 dias por padrão (espelha o contador "A responder" do ML)
            if (statusParam === "UNANSWERED" && !includeOld && q?.date_created) {
              const createdMs = new Date(String(q.date_created)).getTime();
              if (Number.isFinite(createdMs) && nowMs - createdMs > RECENT_UNANSWERED_WINDOW_MS) {
                hiddenOldCount += 1;
                continue;
              }
            }
            rawQuestions.push({
              sellerId: acc.seller_id,
              storeName: acc.account_name,
              token,
              raw: q,
            });
          }
        } catch (err) {
          errors.push({
            sellerId: acc.seller_id,
            accountName: acc.account_name,
            message:
              err instanceof Error ? err.message : "Falha de comunicação com a API do ML.",
          });
        }
      })
    );

    // Ordena fila de pendentes da mais antiga para a mais recente (prioridade SLA, igual ao painel do ML)
    if (statusParam === "UNANSWERED") {
      rawQuestions.sort((a, b) => {
        const ta = new Date(String(a.raw?.date_created || 0)).getTime();
        const tb = new Date(String(b.raw?.date_created || 0)).getTime();
        return ta - tb;
      });
    }

    // Enriquece todos os `item_id` em lote pelo Supabase local (`ml_sale_options`, `ml_variations`, `my_listings`, `erp_listing_links`, `erp_products`)
    const distinctItemIds = Array.from(
      new Set(
        rawQuestions
          .map((x) => String(x.raw?.item_id || "").trim().toUpperCase())
          .filter(Boolean)
      )
    );

    const itemContextByMlb = new Map<string, MlQuestionItemContextDto>();

    if (distinctItemIds.length > 0 && auth.organizationId) {
      const admin = createSupabaseAdminClient();
      const [optsRes, mirrorRes, linksRes] = await Promise.all([
        admin
          .from("ml_sale_options")
          .select(
            "item_id, user_product_id, title, base_price, promo_price, active_price, free_shipping, shipping_mode_label, permalink, thumbnail_url"
          )
          .eq("organization_id", auth.organizationId)
          .in("item_id", distinctItemIds),
        admin
          .from("my_listings")
          .select(
            "external_id, title, current_price, original_price, free_shipping, permalink, thumbnail_url, raw_data"
          )
          .eq("organization_id", auth.organizationId)
          .eq("platform", "mercadolivre")
          .in("external_id", distinctItemIds),
        admin
          .from("erp_listing_links")
          .select("external_listing_id, product_id, quantity_per_sale")
          .eq("organization_id", auth.organizationId)
          .eq("platform", "mercadolivre")
          .in("external_listing_id", distinctItemIds),
      ]);

      const upIds = Array.from(
        new Set(
          (optsRes.data ?? [])
            .map((o: any) => o.user_product_id)
            .filter(Boolean)
            .map((v: any) => String(v))
        )
      );
      const linkedProdIds = Array.from(
        new Set(
          (linksRes.data ?? [])
            .map((l: any) => l.product_id)
            .filter(Boolean)
            .map((v: any) => String(v))
        )
      );

      const [varsRes, erpProdsRes] = await Promise.all([
        upIds.length > 0
          ? admin
              .from("ml_variations")
              .select("user_product_id, sku")
              .eq("organization_id", auth.organizationId)
              .in("user_product_id", upIds)
          : Promise.resolve({ data: [] }),
        admin
          .from("erp_products")
          .select("id, code, name, sku, width, height, depth, dimension_unit, weight_grams, status")
          .eq("organization_id", auth.organizationId)
          .neq("status", "inactive"),
      ]);

      const skuByUpId = new Map<string, string>(
        (varsRes.data ?? [])
          .filter((v: any) => v.sku)
          .map((v: any) => [String(v.user_product_id), String(v.sku)])
      );
      const erpById = new Map<string, any>();
      const erpByCodeOrSku = new Map<string, any>();
      for (const p of erpProdsRes.data ?? []) {
        erpById.set(String(p.id), p);
        if (p.code) erpByCodeOrSku.set(String(p.code).trim().toUpperCase(), p);
        if (p.sku) erpByCodeOrSku.set(String(p.sku).trim().toUpperCase(), p);
      }
      const linkByMlb = new Map<string, any>(
        (linksRes.data ?? []).map((l: any) => [
          String(l.external_listing_id).toUpperCase(),
          l,
        ])
      );

      for (const m of mirrorRes.data ?? []) {
        const mlb = String(m.external_id || "").toUpperCase();
        const rawObj = m.raw_data && typeof m.raw_data === "object" ? (m.raw_data as any) : {};
        itemContextByMlb.set(mlb, {
          itemId: mlb,
          title: String(m.title || mlb),
          sku: rawObj.sku ? String(rawObj.sku) : null,
          thumbnailUrl: m.thumbnail_url ? String(m.thumbnail_url) : null,
          permalink: m.permalink ? String(m.permalink) : null,
          activePriceRs: m.current_price != null ? Number(m.current_price) : null,
          basePriceRs:
            m.original_price != null
              ? Number(m.original_price)
              : m.current_price != null
              ? Number(m.current_price)
              : null,
          promoPriceRs:
            m.original_price != null &&
            Number(m.current_price || 0) < Number(m.original_price)
              ? Number(m.current_price)
              : null,
          shippingModeLabel: rawObj.shipping_mode_label
            ? String(rawObj.shipping_mode_label)
            : null,
          freeShipping: Boolean(m.free_shipping),
          erpProductId: null,
          erpProductName: null,
          erpWeightGrams: null,
          erpDimensionsLabel: null,
        });
      }

      for (const o of optsRes.data ?? []) {
        const mlb = String(o.item_id || "").toUpperCase();
        const existing = itemContextByMlb.get(mlb);
        itemContextByMlb.set(mlb, {
          itemId: mlb,
          title: String(o.title || existing?.title || mlb),
          sku: skuByUpId.get(String(o.user_product_id)) ?? existing?.sku ?? null,
          thumbnailUrl: o.thumbnail_url ? String(o.thumbnail_url) : existing?.thumbnailUrl ?? null,
          permalink: o.permalink ? String(o.permalink) : existing?.permalink ?? null,
          activePriceRs:
            o.active_price != null
              ? Number(o.active_price)
              : o.promo_price != null
              ? Number(o.promo_price)
              : o.base_price != null
              ? Number(o.base_price)
              : existing?.activePriceRs ?? null,
          basePriceRs: o.base_price != null ? Number(o.base_price) : existing?.basePriceRs ?? null,
          promoPriceRs: o.promo_price != null ? Number(o.promo_price) : existing?.promoPriceRs ?? null,
          shippingModeLabel: o.shipping_mode_label
            ? String(o.shipping_mode_label)
            : existing?.shippingModeLabel ?? null,
          freeShipping: Boolean(o.free_shipping),
          erpProductId: null,
          erpProductName: null,
          erpWeightGrams: null,
          erpDimensionsLabel: null,
        });
      }

      // Anexa dimensões e peso do produto ERP vinculado (por vínculo explícito ou match de SKU/Código)
      for (const [mlb, ctxItem] of Array.from(itemContextByMlb.entries())) {
        const link = linkByMlb.get(mlb);
        const skuKey = ctxItem.sku ? ctxItem.sku.trim().toUpperCase() : "";
        const erp =
          (link?.product_id ? erpById.get(String(link.product_id)) : null) ??
          (skuKey ? erpByCodeOrSku.get(skuKey) : null) ??
          null;

        if (erp) {
          ctxItem.erpProductId = String(erp.id);
          ctxItem.erpProductCode = erp.code ? String(erp.code) : null;
          ctxItem.erpProductSku = erp.sku ? String(erp.sku) : null;
          ctxItem.erpProductName = String(erp.name);
          ctxItem.erpWeightGrams =
            erp.weight_grams != null ? Number(erp.weight_grams) : null;
          ctxItem.erpWidth = erp.width != null ? Number(erp.width) : null;
          ctxItem.erpHeight = erp.height != null ? Number(erp.height) : null;
          ctxItem.erpDepth = erp.depth != null ? Number(erp.depth) : null;
          ctxItem.erpDimensionUnit =
            erp.dimension_unit === "mm" ? "mm" : "cm";
          if (erp.width || erp.height || erp.depth) {
            ctxItem.erpDimensionsLabel = `${erp.width || 0}×${erp.height || 0}×${
              erp.depth || 0
            } ${erp.dimension_unit || "cm"}`;
          }
        }
      }
    }

    // Resolve identidade dos compradores (separa nome real vs apelido/nickname do ML!)
    const uniqueBuyerTokens = new Map<number, string>();
    for (const q of rawQuestions.slice(0, 30)) {
      const bId = Number(q.raw?.from?.id || 0);
      if (bId > 0 && !uniqueBuyerTokens.has(bId)) {
        uniqueBuyerTokens.set(bId, q.token);
      }
    }
    const buyerIdentities = new Map<number, ResolvedBuyerIdentity>();
    await Promise.all(
      Array.from(uniqueBuyerTokens.entries()).map(async ([bId, tok]) => {
        const identity = await resolveBuyerIdentity(bId, tok);
        buyerIdentities.set(bId, identity);
      })
    );

    const questions: MlQuestionDto[] = rawQuestions.map(({ sellerId, storeName, raw }) => {
      const itemId = String(raw.item_id || "").toUpperCase();
      const text = String(raw.text || "").trim();
      const status = String(raw.status || "UNANSWERED");
      const dateCreated = String(raw.date_created || "");
      const createdMs = Date.parse(dateCreated);
      const isOverdue =
        status === "UNANSWERED" &&
        Number.isFinite(createdMs) &&
        nowMs - createdMs > OVERDUE_THRESHOLD_MS;

      const buyerId = raw.from?.id ? Number(raw.from.id) : null;
      const fromRealName =
        [raw.from?.first_name, raw.from?.last_name]
          .filter(Boolean)
          .join(" ")
          .trim() || null;
      const resolved = buyerId ? buyerIdentities.get(buyerId) : undefined;
      const realFullName = fromRealName || resolved?.realFullName || null;
      const buyerNickname =
        (raw.from?.nickname ? String(raw.from.nickname).trim() : null) ||
        resolved?.nickname ||
        null;
      // Para exibição na fila mostra o nome real (se existir) ou o apelido;
      // mas buyerFirstName NUNCA recebe o apelido (evita "Bom dia Sora1605827!")
      const buyerName = realFullName || buyerNickname || null;
      const buyerFirstName = realFullName
        ? extractBuyerFirstName(realFullName)
        : "";

      const item = itemContextByMlb.get(itemId) ?? {
        itemId,
        title: `Anúncio ${itemId}`,
        sku: null,
        thumbnailUrl: null,
        permalink: `https://produto.mercadolivre.com.br/${itemId.replace(/^MLB/, "MLB-")}`,
        activePriceRs: null,
        basePriceRs: null,
        promoPriceRs: null,
        shippingModeLabel: null,
        freeShipping: false,
        erpProductId: null,
        erpProductName: null,
        erpWeightGrams: null,
        erpDimensionsLabel: null,
      };

      return {
        id: Number(raw.id),
        sellerId,
        storeName,
        itemId,
        status,
        text,
        dateCreated,
        buyerId,
        buyerName,
        buyerNickname,
        buyerFirstName,
        answerText: raw.answer?.text ? String(raw.answer.text) : null,
        answerDateCreated: raw.answer?.date_created
          ? String(raw.answer.date_created)
          : null,
        isOverdue,
        freightIntent: detectFreightIntent(text),
        item,
      };
    });

    const summary = {
      totalUnanswered: questions.filter((q) => q.status === "UNANSWERED").length,
      totalFreightQuestions: questions.filter((q) => q.freightIntent.isFreightQuestion).length,
      totalOverdue: questions.filter((q) => q.isOverdue).length,
      totalLoaded: questions.length,
      hiddenOldCount,
      hiddenDeletedCount,
    };

    return NextResponse.json({
      success: true,
      accounts: mlAccounts.map((a) => ({
        id: a.id,
        sellerId: a.seller_id,
        accountName: a.account_name,
        status: a.status,
      })),
      summary,
      questions,
      errors,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Erro ao consultar perguntas do Mercado Livre.";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
