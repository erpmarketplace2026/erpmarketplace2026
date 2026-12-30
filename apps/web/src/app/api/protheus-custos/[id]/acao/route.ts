import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const acaoSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("enviar_para_produtos"),
    code: z.string().trim().min(1).max(64),
    sku: z.string().trim().min(1).max(80),
    name: z.string().trim().min(2).max(220),
    unit: z.string().trim().min(1).max(16).default("UN"),
    ncm: z.string().trim().max(20).nullable().optional(),
    supplier: z.string().trim().max(160).nullable().optional(),
  }),
  z.object({
    action: z.literal("atualizar_em_produtos"),
  }),
  z.object({
    action: z.literal("ignorar"),
  }),
]);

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
        error: "Perfil somente leitura não possui permissão para alterar custos/produtos.",
      },
      { status: 403 }
    );
  }

  const triageId = context.params?.id?.trim();
  if (!triageId) {
    return NextResponse.json(
      { success: false, error: "ID de triagem inválido." },
      { status: 400 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = acaoSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error:
          parsed.error.issues[0]?.message ||
          "Dados inválidos para executar ação.",
      },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();
  const orgId = auth.organizationId;
  const nowIso = new Date().toISOString();

  try {
    const { data: triage, error: triErr } = await admin
      .from("protheus_custos_triagem")
      .select("*")
      .eq("organization_id", orgId)
      .eq("id", triageId)
      .maybeSingle();

    if (triErr || !triage) {
      return NextResponse.json(
        { success: false, error: "Item de triagem não encontrado." },
        { status: 404 }
      );
    }

    const input = parsed.data;

    // 1. AÇÃO: IGNORAR
    if (input.action === "ignorar") {
      const nextStatus = triage.produto_erp_id ? "sincronizado" : "ignorado";
      const { error: ignErr } = await admin
        .from("protheus_custos_triagem")
        .update({
          status: nextStatus,
          alteracao_pendente: false,
        })
        .eq("organization_id", orgId)
        .eq("id", triageId);

      if (ignErr) {
        return NextResponse.json(
          { success: false, error: ignErr.message },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        message: "Alteração marcada como ignorada.",
      });
    }

    const custoUnitario = Number(triage.custo_atual || 0);
    const ipiPct = Number(triage.ipi_atual || 0);
    const codigoMaterial = String(triage.codigo_material || "").trim().toUpperCase();

    // 2. AÇÃO: ENVIAR PARA PRODUTOS (Cria ou vincula em erp_products + pricing_product_costs + pricing_code_links)
    if (input.action === "enviar_para_produtos") {
      const cleanCode = input.code.trim().toUpperCase();
      const cleanSku = input.sku.trim().toUpperCase();

      // Verifica se já existe um produto com o mesmo code/SKU na organização para não falhar com constraint
      const qCode = `"${cleanCode.replace(/"/g, "")}"`;
      const qSku = `"${cleanSku.replace(/"/g, "")}"`;
      const { data: existingProd } = await admin
        .from("erp_products")
        .select("id, extra_cost, product_type, uses_ppf_roll")
        .eq("organization_id", orgId)
        .or(`code.eq.${qCode},sku.eq.${qSku}`)
        .limit(1)
        .maybeSingle();

      let targetProductId: string;

      if (existingProd?.id) {
        targetProductId = String(existingProd.id);
        const isSimple =
          existingProd.product_type === "simple" && !Boolean(existingProd.uses_ppf_roll);
        await admin
          .from("erp_products")
          .update({
            manual_cost: round2(custoUnitario),
            ...(isSimple
              ? {
                  total_cost: round2(
                    custoUnitario + Number(existingProd.extra_cost || 0)
                  ),
                }
              : {}),
            ncm: input.ncm?.trim() || null,
            supplier: input.supplier?.trim() || null,
          })
          .eq("organization_id", orgId)
          .eq("id", targetProductId);
      } else {
        const { data: createdProd, error: createErr } = await admin
          .from("erp_products")
          .insert({
            organization_id: orgId,
            user_id: auth.userId,
            product_type: "simple",
            code: cleanCode,
            sku: cleanSku,
            name: input.name.trim(),
            unit: input.unit.trim().toUpperCase() || "UN",
            ncm: input.ncm?.trim() || null,
            supplier: input.supplier?.trim() || null,
            status: "active",
            cost_category: "material",
            manual_cost: round2(custoUnitario),
            extra_cost: 0,
            total_cost: round2(custoUnitario),
          })
          .select("id")
          .single();

        if (createErr || !createdProd) {
          return NextResponse.json(
            {
              success: false,
              error:
                createErr?.message ||
                "Não foi possível cadastrar o produto na tabela oficial.",
            },
            { status: 500 }
          );
        }
        targetProductId = String(createdProd.id);
      }

      // Sincroniza Custo s/ IPI (4 casas) + % IPI em `pricing_product_costs`
      await admin.from("pricing_product_costs").upsert(
        {
          organization_id: orgId,
          product_id: targetProductId,
          cost_amount: custoUnitario,
          cost_source: "protheus",
          cost_updated_at: nowIso,
          ipi_pct_points: ipiPct,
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

      // Grava vínculo De-Para Protheus confirmado
      if (codigoMaterial) {
        await admin.from("pricing_code_links").upsert(
          {
            organization_id: orgId,
            internal_product_id: targetProductId,
            external_system: "protheus",
            seller_id: "",
            external_code: codigoMaterial,
            link_status: "confirmed",
            match_reason: "exact_sku",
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

      await admin
        .from("protheus_custos_triagem")
        .update({
          produto_erp_id: targetProductId,
          status: "sincronizado",
          alteracao_pendente: false,
        })
        .eq("organization_id", orgId)
        .eq("id", triageId);

      return NextResponse.json({
        success: true,
        produtoErpId: targetProductId,
        message: `Produto "${input.name.trim()}" enviado para Produtos ERP com custo e IPI sincronizados!`,
      });
    }

    // 3. AÇÃO: ATUALIZAR EM PRODUTOS (Produto já vinculado em erp_products)
    const targetProductId = triage.produto_erp_id
      ? String(triage.produto_erp_id)
      : null;
    if (!targetProductId) {
      return NextResponse.json(
        {
          success: false,
          error: "Este item ainda não está vinculado a um Produto ERP. Use 'Enviar para Produtos'.",
        },
        { status: 400 }
      );
    }

    const { data: erpProd, error: prodErr } = await admin
      .from("erp_products")
      .select("id, name, product_type, uses_ppf_roll, extra_cost")
      .eq("organization_id", orgId)
      .eq("id", targetProductId)
      .maybeSingle();

    if (prodErr || !erpProd) {
      return NextResponse.json(
        { success: false, error: "Produto vinculado não encontrado na aba Produtos." },
        { status: 404 }
      );
    }

    const isSimple =
      erpProd.product_type === "simple" && !Boolean(erpProd.uses_ppf_roll);
    await admin
      .from("erp_products")
      .update({
        manual_cost: round2(custoUnitario),
        ...(isSimple
          ? {
              total_cost: round2(
                custoUnitario + Number(erpProd.extra_cost || 0)
              ),
            }
          : {}),
      })
      .eq("organization_id", orgId)
      .eq("id", targetProductId);

    await admin.from("pricing_product_costs").upsert(
      {
        organization_id: orgId,
        product_id: targetProductId,
        cost_amount: custoUnitario,
        cost_source: "protheus",
        cost_updated_at: nowIso,
        ipi_pct_points: ipiPct,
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

    await admin
      .from("protheus_custos_triagem")
      .update({
        status: "sincronizado",
        alteracao_pendente: false,
      })
      .eq("organization_id", orgId)
      .eq("id", triageId);

    return NextResponse.json({
      success: true,
      message: `Custo e IPI atualizados com sucesso no produto "${erpProd.name}"!`,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro interno ao atualizar Custos Protheus.",
      },
      { status: 500 }
    );
  }
}
