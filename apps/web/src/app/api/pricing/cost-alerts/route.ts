import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

function isMissingAlertasTable(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    (msg.includes("alertas_custo") &&
      (msg.includes("does not exist") || msg.includes("not find")))
  );
}

export async function GET(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth || !auth.organizationId) {
    return NextResponse.json(
      { success: false, error: "Não autenticado." },
      { status: 401 }
    );
  }

  const sp = request.nextUrl.searchParams;
  const statusFilter = (sp.get("status") || "pendente").trim().toLowerCase();
  const search = (sp.get("q") || "").trim();
  const countOnly = sp.get("countOnly") === "true";

  const admin = createSupabaseAdminClient();

  try {
    // Contagem rápida de pendentes para badge na aba e menu
    const { count: pendingCount, error: countErr } = await admin
      .from("alertas_custo")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", auth.organizationId)
      .eq("status", "pendente");

    if (countErr) {
      if (isMissingAlertasTable(countErr)) {
        return NextResponse.json({
          success: true,
          migrationPending: true,
          pendingCount: 0,
          alerts: [],
        });
      }
      return NextResponse.json(
        { success: false, error: countErr.message },
        { status: 500 }
      );
    }

    if (countOnly) {
      return NextResponse.json({
        success: true,
        migrationPending: false,
        pendingCount: pendingCount ?? 0,
      });
    }

    let query = admin
      .from("alertas_custo")
      .select(
        "id, message_id, numero_nf, fornecedor, codigo_material, descricao, unidade, ncm, quantidade_total, valor_total_nf, produto_id, custo_anterior, ipi_anterior, custo_novo, ipi_novo, custo_final_anterior, custo_final_novo, variacao_percentual, tipo, status, reviewed_at, created_at"
      )
      .eq("organization_id", auth.organizationId)
      .order("created_at", { ascending: false })
      .limit(200);

    if (
      statusFilter === "pendente" ||
      statusFilter === "aprovado" ||
      statusFilter === "ignorado"
    ) {
      query = query.eq("status", statusFilter);
    }

    if (search) {
      const safe = search.replace(/[%_,]/g, "");
      if (safe) {
        query = query.or(
          `codigo_material.ilike.%${safe}%,descricao.ilike.%${safe}%,fornecedor.ilike.%${safe}%,numero_nf.ilike.%${safe}%`
        );
      }
    }

    const { data: rows, error } = await query;
    if (error) {
      if (isMissingAlertasTable(error)) {
        return NextResponse.json({
          success: true,
          migrationPending: true,
          pendingCount: 0,
          alerts: [],
        });
      }
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 500 }
      );
    }

    const prodIds = Array.from(
      new Set(
        (rows ?? [])
          .map((r: any) => r.produto_id)
          .filter(Boolean)
          .map((id: any) => String(id))
      )
    );

    const prodsById = new Map<
      string,
      { id: string; code: string; sku: string; name: string }
    >();
    if (prodIds.length > 0) {
      const { data: prods } = await admin
        .from("erp_products")
        .select("id, code, sku, name")
        .eq("organization_id", auth.organizationId)
        .in("id", prodIds);

      for (const p of prods ?? []) {
        prodsById.set(String(p.id), {
          id: String(p.id),
          code: String(p.code || ""),
          sku: String(p.sku || ""),
          name: String(p.name || ""),
        });
      }
    }

    const alerts = (rows ?? []).map((r: any) => {
      const prod = r.produto_id ? prodsById.get(String(r.produto_id)) ?? null : null;
      return {
        id: String(r.id),
        messageId: String(r.message_id),
        numeroNf: String(r.numero_nf || ""),
        fornecedor: String(r.fornecedor || ""),
        codigoMaterial: String(r.codigo_material || ""),
        descricao: String(r.descricao || ""),
        unidade: r.unidade ? String(r.unidade) : null,
        ncm: r.ncm ? String(r.ncm) : null,
        quantidadeTotal:
          r.quantidade_total != null ? Number(r.quantidade_total) : null,
        valorTotalNf: r.valor_total_nf != null ? Number(r.valor_total_nf) : null,
        produtoId: r.produto_id ? String(r.produto_id) : null,
        produtoErp: prod,
        custoAnterior: r.custo_anterior != null ? Number(r.custo_anterior) : null,
        ipiAnterior: r.ipi_anterior != null ? Number(r.ipi_anterior) : null,
        custoNovo: Number(r.custo_novo || 0),
        ipiNovo: Number(r.ipi_novo || 0),
        custoFinalAnterior:
          r.custo_final_anterior != null ? Number(r.custo_final_anterior) : null,
        custoFinalNovo: Number(r.custo_final_novo || 0),
        variacaoPercentual:
          r.variacao_percentual != null ? Number(r.variacao_percentual) : null,
        tipo: r.tipo as "alteracao_custo" | "nao_cadastrado",
        status: r.status as "pendente" | "aprovado" | "ignorado",
        reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
        createdAt: String(r.created_at),
      };
    });

    return NextResponse.json({
      success: true,
      migrationPending: false,
      pendingCount: pendingCount ?? 0,
      alerts,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro ao carregar alertas de custo.",
      },
      { status: 500 }
    );
  }
}
