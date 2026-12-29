import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { syncMercadoLivreItemBySeller } from "@/lib/mercadolivre/webhook-sync";

export const dynamic = "force-dynamic";

const refreshListingSchema = z.object({
  sellerId: z.string().trim().min(1, "sellerId obrigatório."),
  mlbId: z
    .string()
    .trim()
    .regex(/^ML[A-Z]\d+$/i, "Código MLB inválido."),
});

/**
 * POST /api/pricing/listings/refresh
 * Atualiza sob demanda (1 clique) preço vigente, campanha promocional ativa, frete e status
 * de um único anúncio Mercado Livre diretamente da API oficial (somente leitura GET).
 */
export async function POST(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json(
      { success: false, error: "Não autenticado." },
      { status: 401 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = refreshListingSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Parâmetros inválidos.",
      },
      { status: 400 }
    );
  }

  const { sellerId, mlbId } = parsed.data;

  try {
    const admin = createSupabaseAdminClient();
    let integQuery = admin
      .from("marketplace_integrations")
      .select("id, seller_id")
      .eq("platform", "mercadolivre")
      .eq("seller_id", sellerId)
      .eq("is_active", true);

    integQuery = auth.organizationId
      ? integQuery.eq("organization_id", auth.organizationId)
      : integQuery.eq("user_id", auth.userId);

    const { data: integRow } = await integQuery.maybeSingle();
    if (!integRow) {
      return NextResponse.json(
        {
          success: false,
          error: "A loja Mercado Livre informada não está ativa nesta organização.",
        },
        { status: 403 }
      );
    }

    const outcome = await syncMercadoLivreItemBySeller({
      sellerId,
      mlbId: mlbId.toUpperCase(),
      force: true,
    });

    if (!outcome.synced) {
      return NextResponse.json(
        {
          success: false,
          error:
            outcome.reason === "seller_not_connected"
              ? "Token da loja Mercado Livre indisponível. Reconecte a conta em Configurações."
              : "Não foi possível atualizar os dados deste anúncio no Mercado Livre.",
          reason: outcome.reason,
        },
        { status: 502 }
      );
    }

    // Garante que overrides antigos salvos como "base_full" (quando ainda não havia campanha)
    // voltem automaticamente para "active_promo" ao atualizar o anúncio sob demanda.
    if (auth.organizationId) {
      await admin
        .from("pricing_listing_overrides")
        .update({ preferred_price_mode: "active_promo" })
        .eq("organization_id", auth.organizationId)
        .eq("platform", "mercadolivre")
        .eq("external_item_id", mlbId.toUpperCase())
        .eq("preferred_price_mode", "base_full");
    }

    return NextResponse.json({
      success: true,
      mlbId: mlbId.toUpperCase(),
      listingsUpdated: outcome.listingsUpdated,
      message: "Preço, promoção e dados do anúncio atualizados direto do Mercado Livre!",
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro interno ao atualizar anúncio do Mercado Livre.",
      },
      { status: 500 }
    );
  }
}
