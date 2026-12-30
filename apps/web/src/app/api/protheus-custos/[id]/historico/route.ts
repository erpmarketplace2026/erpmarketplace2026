import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: { id: string } }
) {
  const auth = await getAuthContext();
  if (!auth || !auth.organizationId) {
    return NextResponse.json(
      { success: false, error: "Não autenticado." },
      { status: 401 }
    );
  }

  const triageId = context.params?.id?.trim();
  if (!triageId) {
    return NextResponse.json(
      { success: false, error: "ID inválido." },
      { status: 400 }
    );
  }

  const admin = createSupabaseAdminClient();

  try {
    const { data: triageRow, error: triageErr } = await admin
      .from("protheus_custos_triagem")
      .select("id, codigo_material, descricao, unidade")
      .eq("organization_id", auth.organizationId)
      .eq("id", triageId)
      .maybeSingle();

    if (triageErr || !triageRow) {
      return NextResponse.json(
        { success: false, error: "Item de triagem não encontrado." },
        { status: 404 }
      );
    }

    const { data: histRows, error: histErr } = await admin
      .from("protheus_custos_historico")
      .select(
        "id, codigo_material, numero_nf, fornecedor, data_entrada, quantidade, custo_unitario, ipi, custo_final, variacao_pct, created_at"
      )
      .eq("organization_id", auth.organizationId)
      .eq("codigo_material", triageRow.codigo_material)
      .order("data_entrada", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(500);

    if (histErr) {
      return NextResponse.json(
        { success: false, error: histErr.message },
        { status: 500 }
      );
    }

    const entries = (histRows ?? []).map((h: any) => ({
      id: String(h.id),
      codigoMaterial: String(h.codigo_material),
      numeroNf: String(h.numero_nf || ""),
      fornecedor: h.fornecedor ? String(h.fornecedor) : null,
      dataEntrada: String(h.data_entrada),
      quantidade: Number(h.quantidade || 0),
      custoUnitario: Number(h.custo_unitario || 0),
      ipi: Number(h.ipi || 0),
      custoFinal: Number(h.custo_final || 0),
      variacaoPct: h.variacao_pct != null ? Number(h.variacao_pct) : null,
    }));

    return NextResponse.json({
      success: true,
      item: {
        id: String(triageRow.id),
        codigoMaterial: String(triageRow.codigo_material),
        descricao: String(triageRow.descricao || ""),
        unidade: String(triageRow.unidade || "UN"),
      },
      entries,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro ao consultar histórico de custos.",
      },
      { status: 500 }
    );
  }
}
