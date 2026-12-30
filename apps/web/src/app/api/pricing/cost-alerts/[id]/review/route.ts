import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const reviewSchema = z.object({
  action: z.enum(["approve", "ignore"]),
  produtoId: z.string().uuid().nullable().optional(),
});

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export async function POST(
  request: NextRequest,
  context: { params: { id: string } }
) {
  const auth = await getAuthContext();
  if (!auth || !auth.organizationId) {
    return NextResponse.json(
      { success: false, error: "Não autenticado." },
      { status: 401 }
    );
  }

  if (auth.role === "read_only") {
    return NextResponse.json(
      {
        success: false,
        error: "Perfil somente leitura não tem permissão para revisar alertas de custo.",
      },
      { status: 403 }
    );
  }

  const alertId = context.params?.id?.trim();
  if (!alertId) {
    return NextResponse.json(
      { success: false, error: "ID do alerta inválido." },
      { status: 400 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = reviewSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Ação inválida.",
      },
      { status: 400 }
    );
  }

  const { action, produtoId: explicitProdutoId } = parsed.data;
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  try {
    const { data: alertRow, error: fetchErr } = await admin
      .from("alertas_custo")
      .select("*")
      .eq("organization_id", auth.organizationId)
      .eq("id", alertId)
      .maybeSingle();

    if (fetchErr || !alertRow) {
      return NextResponse.json(
        { success: false, error: "Alerta de custo não encontrado nesta organização." },
        { status: 404 }
      );
    }

    if (action === "ignore") {
      const { error: ignErr } = await admin
        .from("alertas_custo")
        .update({
          status: "ignorado",
          reviewed_by: auth.userId,
          reviewed_at: nowIso,
        })
        .eq("organization_id", auth.organizationId)
        .eq("id", alertId);

      if (ignErr) {
        return NextResponse.json(
          { success: false, error: ignErr.message },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        status: "ignorado",
        message: "Alerta marcado como ignorado.",
      });
    }

    // Ação: "approve" -> Atualiza Custo s/ IPI + % IPI em `pricing_product_costs` E sincroniza `manual_cost` em `erp_products`
    let targetProdId: string | null =
      explicitProdutoId || (alertRow.produto_id ? String(alertRow.produto_id) : null);

    const cleanCode = String(alertRow.codigo_material || "").trim().toUpperCase();

    // Caso o item tenha chegado como `nao_cadastrado` e o usuário acabou de cadastrá-lo em Produtos ERP, tenta localizar pelo código/SKU
    if (!targetProdId && cleanCode) {
      const { data: matchedByCode } = await admin
        .from("erp_products")
        .select("id")
        .eq("organization_id", auth.organizationId)
        .or(`code.eq.${cleanCode},sku.eq.${cleanCode}`)
        .limit(1)
        .maybeSingle();

      if (matchedByCode?.id) {
        targetProdId = String(matchedByCode.id);
      }
    }

    if (!targetProdId) {
      return NextResponse.json(
        {
          success: false,
          error: `O código ${cleanCode} ainda não está vinculado a um produto no ERP. Selecione um produto existente ao lado ou cadastre-o em Produtos ERP antes de aprovar.`,
        },
        { status: 400 }
      );
    }

    const { data: erpProd, error: prodErr } = await admin
      .from("erp_products")
      .select("id, code, sku, name, product_type, uses_ppf_roll, extra_cost")
      .eq("organization_id", auth.organizationId)
      .eq("id", targetProdId)
      .maybeSingle();

    if (prodErr || !erpProd) {
      return NextResponse.json(
        { success: false, error: "Produto interno selecionado não pertence a esta organização." },
        { status: 404 }
      );
    }

    const custoNovo = Number(alertRow.custo_novo || 0);
    const ipiNovo = Number(alertRow.ipi_novo || 0);

    // 1. Upsert em `pricing_product_costs` (Custo s/ IPI + % IPI separados para não cobrar IPI 2x nas fórmulas!)
    const { error: upsertCostErr } = await admin
      .from("pricing_product_costs")
      .upsert(
        {
          organization_id: auth.organizationId,
          product_id: targetProdId,
          cost_amount: custoNovo,
          cost_source: "protheus",
          cost_updated_at: nowIso,
          ipi_pct_points: ipiNovo,
          ipi_source: "protheus",
          ipi_updated_at: nowIso,
          pending_protheus_cost: null,
          pending_protheus_ipi_pct_points: null,
          pending_protheus_synced_at: null,
          has_protheus_divergence: false,
          updated_by: auth.userId,
        },
        { onConflict: "organization_id,product_id" }
      );

    if (upsertCostErr) {
      return NextResponse.json(
        {
          success: false,
          error: `Falha ao atualizar custo na Precificação: ${upsertCostErr.message}`,
        },
        { status: 500 }
      );
    }

    // 2. Se o código veio como `nao_cadastrado` e o usuário vinculou manualmente, grava o vínculo De-Para Protheus confirmado!
    if (cleanCode && cleanCode !== String(erpProd.code || "").toUpperCase()) {
      await admin.from("pricing_code_links").upsert(
        {
          organization_id: auth.organizationId,
          internal_product_id: targetProdId,
          external_system: "protheus",
          seller_id: "",
          external_code: cleanCode,
          link_status: "confirmed",
          match_reason: "manual",
          confidence_score: 100,
          confirmed_by: auth.userId,
          confirmed_at: nowIso,
        },
        {
          onConflict:
            "organization_id,internal_product_id,external_system,seller_id,external_code",
        }
      );
    }

    // 3. Sincroniza `manual_cost` (e `total_cost` em produtos simples) em `erp_products` com o Custo s/ IPI
    const isSimple =
      erpProd.product_type === "simple" && !Boolean(erpProd.uses_ppf_roll);
    const erpPatch: Record<string, unknown> = {
      manual_cost: round2(custoNovo),
    };
    if (isSimple) {
      erpPatch.total_cost = round2(custoNovo + Number(erpProd.extra_cost || 0));
    }

    await admin
      .from("erp_products")
      .update(erpPatch)
      .eq("organization_id", auth.organizationId)
      .eq("id", targetProdId);

    // 4. Marca o alerta como `aprovado`
    const { error: updAlertErr } = await admin
      .from("alertas_custo")
      .update({
        status: "aprovado",
        produto_id: targetProdId,
        reviewed_by: auth.userId,
        reviewed_at: nowIso,
      })
      .eq("organization_id", auth.organizationId)
      .eq("id", alertId);

    if (updAlertErr) {
      return NextResponse.json(
        { success: false, error: updAlertErr.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      status: "aprovado",
      message: `Custo (${custoNovo.toLocaleString("pt-BR", {
        style: "currency",
        currency: "BRL",
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      })}) e IPI (${ipiNovo.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}%) aprovados e atualizados no produto ${erpProd.name}!`,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro interno ao revisar alerta de custo.",
      },
      { status: 500 }
    );
  }
}
