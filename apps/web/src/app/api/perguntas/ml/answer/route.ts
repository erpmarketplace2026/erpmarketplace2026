import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { getActiveMarketplaceToken } from "@/lib/services/marketplaceIntegrations";

export const dynamic = "force-dynamic";

const answerBodySchema = z.object({
  sellerId: z.string().trim().min(1, "Informe a conta Mercado Livre."),
  questionId: z.coerce.number().int().positive("ID da pergunta inválido."),
  text: z
    .string()
    .trim()
    .min(2, "Digite uma resposta com pelo menos 2 caracteres.")
    .max(2000, "A resposta do Mercado Livre suporta no máximo 2.000 caracteres."),
});

export async function POST(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  if (auth.role === "read_only") {
    return NextResponse.json(
      {
        success: false,
        error: "Seu perfil é somente leitura e não tem permissão para enviar respostas ao Mercado Livre.",
      },
      { status: 403 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = answerBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Dados da resposta inválidos.",
      },
      { status: 400 }
    );
  }

  const { sellerId, questionId, text } = parsed.data;

  try {
    // Valida isolamento multi-tenant: garante que `sellerId` pertence à organização autenticada
    const admin = createSupabaseAdminClient();
    let integQuery = admin
      .from("marketplace_integrations")
      .select("id, seller_id, account_name")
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
          error: "A conta Mercado Livre informada não pertence a esta organização.",
        },
        { status: 403 }
      );
    }

    const token = await getActiveMarketplaceToken(
      "mercadolivre",
      { userId: auth.userId, organizationId: auth.organizationId },
      sellerId
    );
    if (!token) {
      return NextResponse.json(
        {
          success: false,
          error: "Token OAuth da loja Mercado Livre indisponível. Reconecte a conta em Configurações.",
        },
        { status: 401 }
      );
    }

    const mlRes = await fetch("https://api.mercadolibre.com/answers", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        question_id: questionId,
        text,
      }),
      cache: "no-store",
    });

    const mlJson = await mlRes.json().catch(() => null);
    if (!mlRes.ok) {
      const causeText = Array.isArray(mlJson?.cause)
        ? mlJson.cause
            .map((c: any) => c?.message || c?.code)
            .filter(Boolean)
            .join("; ")
        : "";
      const rawMlMsg = [mlJson?.message, causeText, mlJson?.error]
        .filter((part, idx, arr) => Boolean(part) && arr.indexOf(part) === idx)
        .join(" — ");

      const baseMsg = rawMlMsg
        ? `Mercado Livre (HTTP ${mlRes.status}): ${rawMlMsg}`
        : `Mercado Livre recusou a resposta (HTTP ${mlRes.status}).`;

      const hint =
        mlRes.status === 403
          ? " Verifique no DevCenter do Mercado Livre se o escopo 'Escrita' (write) está ativo e desconecte/reconecte a loja em Configurações."
          : mlRes.status === 400
          ? " Verifique se a pergunta ainda está aberta ou se o texto contém algum link/contato bloqueado pelo Mercado Livre."
          : "";

      return NextResponse.json(
        { success: false, error: `${baseMsg}${hint}` },
        { status: mlRes.status >= 400 && mlRes.status < 500 ? mlRes.status : 502 }
      );
    }

    return NextResponse.json({
      success: true,
      questionId,
      message: "Resposta enviada com sucesso ao Mercado Livre!",
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Falha ao enviar resposta ao Mercado Livre.";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
