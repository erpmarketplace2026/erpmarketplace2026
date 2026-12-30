import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

function isMissingProtheusTables(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    (msg.includes("protheus_custos_triagem") &&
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
  const countOnly = sp.get("countOnly") === "true";
  const filter = (sp.get("filter") || "todos").trim().toLowerCase();
  const search = (sp.get("q") || "").trim();

  const admin = createSupabaseAdminClient();
  const orgId = auth.organizationId;

  try {
    if (countOnly) {
      const { count, error } = await admin
        .from("protheus_custos_triagem")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("alteracao_pendente", true);

      if (error) {
        if (isMissingProtheusTables(error)) {
          return NextResponse.json({
            success: true,
            migrationPending: true,
            pendingCount: 0,
          });
        }
        return NextResponse.json(
          { success: false, error: error.message },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        migrationPending: false,
        pendingCount: count ?? 0,
      });
    }

    // KPIs leves em paralelo (head: true -> zero tráfego de linhas)
    const [totalRes, pendentesRes, novosRes, emProdutosRes] = await Promise.all([
      admin
        .from("protheus_custos_triagem")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId),
      admin
        .from("protheus_custos_triagem")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("alteracao_pendente", true),
      admin
        .from("protheus_custos_triagem")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .is("produto_erp_id", null)
        .neq("status", "ignorado"),
      admin
        .from("protheus_custos_triagem")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .not("produto_erp_id", "is", null),
    ]);

    if (totalRes.error) {
      if (isMissingProtheusTables(totalRes.error)) {
        return NextResponse.json({
          success: true,
          migrationPending: true,
          kpis: {
            totalMonitorados: 0,
            alteracoesPendentes: 0,
            novosItens: 0,
            sincronizadosComProdutos: 0,
          },
          items: [],
        });
      }
      return NextResponse.json(
        { success: false, error: totalRes.error.message },
        { status: 500 }
      );
    }

    let query = admin
      .from("protheus_custos_triagem")
      .select("*")
      .eq("organization_id", orgId)
      .order("alteracao_pendente", { ascending: false })
      .order("updated_at", { ascending: false })
      .limit(300);

    if (filter === "pendentes") {
      query = query.eq("alteracao_pendente", true);
    } else if (filter === "novos") {
      query = query.is("produto_erp_id", null).neq("status", "ignorado");
    } else if (filter === "em_produtos") {
      query = query.not("produto_erp_id", "is", null);
    }

    if (search) {
      const safe = search.replace(/[%_,]/g, "");
      if (safe) {
        query = query.or(
          `codigo_material.ilike.%${safe}%,descricao.ilike.%${safe}%,fornecedor.ilike.%${safe}%,ultima_nf.ilike.%${safe}%`
        );
      }
    }

    const { data: rows, error: listErr } = await query;
    if (listErr) {
      return NextResponse.json(
        { success: false, error: listErr.message },
        { status: 500 }
      );
    }

    const prodIds = Array.from(
      new Set(
        (rows ?? [])
          .map((r: any) => r.produto_erp_id)
          .filter(Boolean)
          .map((id: any) => String(id))
      )
    );

    const prodsById = new Map<
      string,
      {
        id: string;
        code: string;
        sku: string;
        name: string;
        custoAtual: number | null;
        ipiAtual: number;
        custoFinalAtual: number | null;
      }
    >();
    if (prodIds.length > 0) {
      const [prodsRes, costsRes] = await Promise.all([
        admin
          .from("erp_products")
          .select("id, code, sku, name, manual_cost, total_cost")
          .eq("organization_id", orgId)
          .in("id", prodIds),
        admin
          .from("pricing_product_costs")
          .select("product_id, cost_amount, ipi_pct_points")
          .eq("organization_id", orgId)
          .in("product_id", prodIds),
      ]);

      const costRowByProdId = new Map<
        string,
        { costAmount: number | null; ipiPct: number | null }
      >();
      for (const c of costsRes.data ?? []) {
        costRowByProdId.set(String(c.product_id), {
          costAmount: c.cost_amount != null ? Number(c.cost_amount) : null,
          ipiPct: c.ipi_pct_points != null ? Number(c.ipi_pct_points) : null,
        });
      }

      for (const p of prodsRes.data ?? []) {
        const pid = String(p.id);
        const costRec = costRowByProdId.get(pid);
        const resolvedCost =
          costRec?.costAmount != null && Number.isFinite(costRec.costAmount)
            ? costRec.costAmount
            : p.manual_cost != null && Number(p.manual_cost) > 0
            ? Number(p.manual_cost)
            : p.total_cost != null && Number(p.total_cost) > 0
            ? Number(p.total_cost)
            : null;
        const resolvedIpi =
          costRec?.ipiPct != null && Number.isFinite(costRec.ipiPct)
            ? costRec.ipiPct
            : 0;
        const resolvedFinal =
          resolvedCost != null
            ? Math.round(resolvedCost * (1 + resolvedIpi / 100) * 10000) / 10000
            : null;

        prodsById.set(pid, {
          id: pid,
          code: String(p.code || ""),
          sku: String(p.sku || ""),
          name: String(p.name || ""),
          custoAtual: resolvedCost,
          ipiAtual: resolvedIpi,
          custoFinalAtual: resolvedFinal,
        });
      }
    }

    const items = (rows ?? []).map((r: any) => ({
      id: String(r.id),
      codigoMaterial: String(r.codigo_material || ""),
      descricao: String(r.descricao || ""),
      unidade: r.unidade ? String(r.unidade) : "UN",
      ncm: r.ncm ? String(r.ncm) : null,
      fornecedor: r.fornecedor ? String(r.fornecedor) : null,
      ultimaNf: r.ultima_nf ? String(r.ultima_nf) : null,
      dataUltimaEntrada: r.data_ultima_entrada
        ? String(r.data_ultima_entrada)
        : null,
      custoAnterior: r.custo_anterior != null ? Number(r.custo_anterior) : null,
      custoAtual: Number(r.custo_atual || 0),
      ipiAnterior: r.ipi_anterior != null ? Number(r.ipi_anterior) : null,
      ipiAtual: Number(r.ipi_atual || 0),
      custoFinalAnterior:
        r.custo_final_anterior != null ? Number(r.custo_final_anterior) : null,
      custoFinalAtual: Number(r.custo_final_atual || 0),
      variacaoCustoPct:
        r.variacao_custo_pct != null ? Number(r.variacao_custo_pct) : null,
      variacaoIpiDiff:
        r.variacao_ipi_diff != null ? Number(r.variacao_ipi_diff) : null,
      status: r.status as "novo" | "alterado" | "sincronizado" | "ignorado",
      alteracaoPendente: Boolean(r.alteracao_pendente),
      produtoErpId: r.produto_erp_id ? String(r.produto_erp_id) : null,
      produtoErp: r.produto_erp_id
        ? prodsById.get(String(r.produto_erp_id)) ?? null
        : null,
      updatedAt: String(r.updated_at),
    }));

    return NextResponse.json({
      success: true,
      migrationPending: false,
      kpis: {
        totalMonitorados: totalRes.count ?? 0,
        alteracoesPendentes: pendentesRes.count ?? 0,
        novosItens: novosRes.count ?? 0,
        sincronizadosComProdutos: emProdutosRes.count ?? 0,
      },
      items,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro ao consultar triagem de Custos Protheus.",
      },
      { status: 500 }
    );
  }
}
