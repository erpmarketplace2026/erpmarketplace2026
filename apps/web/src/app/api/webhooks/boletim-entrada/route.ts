import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { safeEqual } from "@/lib/security/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  evaluateProtheusTriageStep,
  extractValidBoletimTextsFromPayload,
  parseBoletimEntradaText,
  type ExistingProtheusTriageRow,
} from "@/lib/boletim/boletim-parser";
import {
  sendTelegramProtheusNotification,
  type TelegramProtheusInvoiceAlert,
} from "@/lib/boletim/telegram-notifier";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const attachmentSchema = z.object({
  nome: z.string().default(""),
  mimeType: z.string().default("text/plain"),
  texto: z.string().nullable().optional(),
  base64: z.string().nullable().optional(),
});

const webhookPayloadSchema = z.object({
  messageId: z.string().trim().min(1, "messageId obrigatório."),
  assunto: z.string().default(""),
  remetente: z.string().default(""),
  dataRecebimento: z.string().default(""),
  corpoTexto: z.string().default(""),
  anexos: z.array(attachmentSchema).default([]),
});

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function verifyApiKey(providedKey: string | null): boolean {
  const expected = (process.env.BOLETIM_WEBHOOK_API_KEY ?? "").trim();
  const provided = (providedKey ?? "").trim();
  if (!expected || !provided) return false;
  return safeEqual(provided, expected);
}

async function resolveOrganizationId(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  headerOrgId: string | null
): Promise<string | null> {
  const explicit =
    headerOrgId?.trim() || process.env.BOLETIM_ORGANIZATION_ID?.trim() || "";
  if (explicit) {
    const { data } = await admin
      .from("organizations")
      .select("id")
      .eq("id", explicit)
      .maybeSingle();
    if (data?.id) return String(data.id);
  }

  const { data: firstOrg } = await admin
    .from("organizations")
    .select("id")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  return firstOrg?.id ? String(firstOrg.id) : null;
}

function resolveFallbackIsoDate(rawIso?: string): string {
  if (rawIso) {
    const ts = Date.parse(rawIso);
    if (Number.isFinite(ts)) {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
      }).format(new Date(ts));
    }
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
}

export async function POST(request: NextRequest) {
  // 1. Validação estrita do header x-api-key
  if (!verifyApiKey(request.headers.get("x-api-key"))) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = webhookPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ||
          "Payload inválido para Boletim de Entrada.",
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    const organizationId = await resolveOrganizationId(
      admin,
      request.headers.get("x-organization-id")
    );
    if (!organizationId) {
      return NextResponse.json(
        { ok: false, error: "Organização destino não encontrada no ERP." },
        { status: 500 }
      );
    }

    // 2. Idempotência por messageId em `protheus_boletins_processados`
    const { data: existingMsg, error: msgCheckErr } = await admin
      .from("protheus_boletins_processados")
      .select("id, numero_nf, total_itens")
      .eq("organization_id", organizationId)
      .eq("message_id", payload.messageId)
      .maybeSingle();

    if (
      msgCheckErr &&
      (msgCheckErr.code === "42P01" || msgCheckErr.code === "PGRST205")
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Tabelas protheus_* ainda não criadas no Supabase. Execute a migration 20261230120000_create_protheus_custos_module.sql.",
        },
        { status: 503 }
      );
    }

    if (existingMsg) {
      return NextResponse.json({
        ok: true,
        alreadyProcessed: true,
        message: "Boletim já consta no histórico de processados.",
        messageId: payload.messageId,
        numeroNf: existingMsg.numero_nf,
        totalItens: existingMsg.total_itens,
      });
    }

    // 3. Lê apenas anexos .txt com "BOLETIM DE ENTRADA" (ou corpoTexto como fallback)
    const validTexts = extractValidBoletimTextsFromPayload({
      corpoTexto: payload.corpoTexto,
      anexos: payload.anexos,
    });

    const rawInvoices = validTexts.flatMap((t) => parseBoletimEntradaText(t));
    const uniqueInvoicesMap = new Map<string, (typeof rawInvoices)[number]>();
    for (const inv of rawInvoices) {
      const k = `${inv.numeroNf}|${inv.fornecedor}|${inv.itens.length}`;
      if (!uniqueInvoicesMap.has(k)) uniqueInvoicesMap.set(k, inv);
    }
    const invoices = Array.from(uniqueInvoicesMap.values());

    const fallbackDate = resolveFallbackIsoDate(payload.dataRecebimento);

    if (invoices.length === 0) {
      await admin.from("protheus_boletins_processados").insert({
        organization_id: organizationId,
        message_id: payload.messageId,
        numero_nf: null,
        fornecedor: null,
        data_entrada: fallbackDate,
        total_itens: 0,
      });

      return NextResponse.json({
        ok: true,
        alreadyProcessed: false,
        messageId: payload.messageId,
        totalItens: 0,
        alertsGenerated: 0,
        message: "Nenhum anexo ou texto contendo BOLETIM DE ENTRADA válido.",
      });
    }

    const allCodes = Array.from(
      new Set(
        invoices.flatMap((inv) =>
          inv.itens.map((it) => it.codigoMaterial.trim().toUpperCase())
        )
      )
    );

    // 4. Consultas em LOTE: triagem existente, última entrada histórica e vínculo com Produtos ERP
    const [triagemRes, histRes, erpByCodeRes, erpBySkuRes, linksRes] =
      await Promise.all([
        admin
          .from("protheus_custos_triagem")
          .select("*")
          .eq("organization_id", organizationId)
          .in("codigo_material", allCodes),
        admin
          .from("protheus_custos_historico")
          .select("codigo_material, numero_nf, custo_unitario, data_entrada, created_at")
          .eq("organization_id", organizationId)
          .in("codigo_material", allCodes)
          .order("data_entrada", { ascending: false })
          .order("created_at", { ascending: false }),
        admin
          .from("erp_products")
          .select("id, code, sku")
          .eq("organization_id", organizationId)
          .in("code", allCodes),
        admin
          .from("erp_products")
          .select("id, code, sku")
          .eq("organization_id", organizationId)
          .in("sku", allCodes),
        admin
          .from("pricing_code_links")
          .select("internal_product_id, external_code")
          .eq("organization_id", organizationId)
          .eq("external_system", "protheus")
          .eq("link_status", "confirmed")
          .in("external_code", allCodes),
      ]);

    const existingTriageByCode = new Map<string, ExistingProtheusTriageRow>();
    for (const row of triagemRes.data ?? []) {
      existingTriageByCode.set(String(row.codigo_material).toUpperCase(), {
        id: String(row.id),
        codigo_material: String(row.codigo_material).toUpperCase(),
        custo_anterior:
          row.custo_anterior != null ? Number(row.custo_anterior) : null,
        custo_atual: Number(row.custo_atual || 0),
        ipi_anterior: row.ipi_anterior != null ? Number(row.ipi_anterior) : null,
        ipi_atual: Number(row.ipi_atual || 0),
        custo_final_anterior:
          row.custo_final_anterior != null
            ? Number(row.custo_final_anterior)
            : null,
        custo_final_atual: Number(row.custo_final_atual || 0),
        variacao_custo_pct:
          row.variacao_custo_pct != null ? Number(row.variacao_custo_pct) : null,
        variacao_ipi_diff:
          row.variacao_ipi_diff != null ? Number(row.variacao_ipi_diff) : null,
        status: row.status,
        alteracao_pendente: Boolean(row.alteracao_pendente),
        produto_erp_id: row.produto_erp_id ? String(row.produto_erp_id) : null,
      });
    }

    // Último custo histórico conhecido de cada código (para calcular variacao_pct no histórico)
    const lastHistCostByCode = new Map<string, { numeroNf: string; custoUnitario: number }>();
    for (const h of histRes.data ?? []) {
      const code = String(h.codigo_material).toUpperCase();
      if (!lastHistCostByCode.has(code)) {
        lastHistCostByCode.set(code, {
          numeroNf: String(h.numero_nf || ""),
          custoUnitario: Number(h.custo_unitario || 0),
        });
      }
    }

    // Mapa código -> produto_erp_id já cadastrado em erp_products (se houver)
    const erpProductIdByCode = new Map<string, string>();
    for (const p of [...(erpByCodeRes.data ?? []), ...(erpBySkuRes.data ?? [])]) {
      if (p.code) erpProductIdByCode.set(String(p.code).trim().toUpperCase(), String(p.id));
      if (p.sku) erpProductIdByCode.set(String(p.sku).trim().toUpperCase(), String(p.id));
    }
    for (const l of linksRes.data ?? []) {
      if (l.external_code && l.internal_product_id) {
        erpProductIdByCode.set(
          String(l.external_code).trim().toUpperCase(),
          String(l.internal_product_id)
        );
      }
    }

    const historicoRowsToUpsert: Array<Record<string, unknown>> = [];
    const triagemRowsToUpsert = new Map<string, Record<string, unknown>>();
    const telegramInvoices: TelegramProtheusInvoiceAlert[] = [];
    let totalExtractedItems = 0;

    for (const inv of invoices) {
      const dataEntrada = inv.dataEntradaIso || fallbackDate;
      const numeroNf = inv.numeroNf || `MSG-${payload.messageId.slice(-10)}`;
      const telegramItems: TelegramProtheusInvoiceAlert["items"] = [];

      for (const item of inv.itens) {
        totalExtractedItems += 1;
        const code = item.codigoMaterial.trim().toUpperCase();

        // 4.1 Histórico anual: calcula variacao_pct vs entrada imediatamente anterior
        const prevHist = lastHistCostByCode.get(code);
        const variacaoHistPct =
          prevHist &&
          prevHist.numeroNf !== numeroNf &&
          prevHist.custoUnitario > 0
            ? round2(
                ((item.custoUnitarioReal - prevHist.custoUnitario) /
                  prevHist.custoUnitario) *
                  100
              )
            : null;

        historicoRowsToUpsert.push({
          organization_id: organizationId,
          codigo_material: code,
          numero_nf: numeroNf,
          fornecedor: inv.fornecedor || null,
          data_entrada: dataEntrada,
          quantidade: item.quantidadeTotal,
          custo_unitario: item.custoUnitarioReal,
          ipi: item.ipiPct,
          custo_final: item.custoFinalComIpi,
          variacao_pct: variacaoHistPct,
        });

        lastHistCostByCode.set(code, {
          numeroNf,
          custoUnitario: item.custoUnitarioReal,
        });

        // 4.2 Triagem consolidada (1 linha por codigo_material, NUNCA altera erp_products automaticamente!)
        const existingTriage = existingTriageByCode.get(code) ?? null;
        const evalTriage = evaluateProtheusTriageStep({
          existing: existingTriage,
          custoUnitarioNovo: item.custoUnitarioReal,
          ipiNovo: item.ipiPct,
        });

        const resolvedProdutoErpId =
          existingTriage?.produto_erp_id ?? erpProductIdByCode.get(code) ?? null;

        triagemRowsToUpsert.set(code, {
          organization_id: organizationId,
          codigo_material: code,
          descricao: item.descricao,
          unidade: item.unidade || "UN",
          ncm: item.ncm || null,
          fornecedor: inv.fornecedor || null,
          ultima_nf: numeroNf,
          data_ultima_entrada: dataEntrada,
          custo_anterior: evalTriage.custoAnterior,
          custo_atual: evalTriage.custoAtual,
          ipi_anterior: evalTriage.ipiAnterior,
          ipi_atual: evalTriage.ipiAtual,
          custo_final_anterior: evalTriage.custoFinalAnterior,
          custo_final_atual: evalTriage.custoFinalAtual,
          variacao_custo_pct: evalTriage.variacaoCustoPct,
          variacao_ipi_diff: evalTriage.variacaoIpiDiff,
          status: evalTriage.status,
          alteracao_pendente: evalTriage.alteracaoPendente,
          produto_erp_id: resolvedProdutoErpId,
        });

        // Atualiza mapa em memória caso a mesma requisição traga 2 notas seguidas do mesmo código
        existingTriageByCode.set(code, {
          id: existingTriage?.id ?? "",
          codigo_material: code,
          custo_anterior: evalTriage.custoAnterior,
          custo_atual: evalTriage.custoAtual,
          ipi_anterior: evalTriage.ipiAnterior,
          ipi_atual: evalTriage.ipiAtual,
          custo_final_anterior: evalTriage.custoFinalAnterior,
          custo_final_atual: evalTriage.custoFinalAtual,
          variacao_custo_pct: evalTriage.variacaoCustoPct,
          variacao_ipi_diff: evalTriage.variacaoIpiDiff,
          status: evalTriage.status,
          alteracao_pendente: evalTriage.alteracaoPendente,
          produto_erp_id: resolvedProdutoErpId,
        });

        if (evalTriage.shouldNotifyTelegram) {
          telegramItems.push({
            codigoMaterial: code,
            descricao: item.descricao,
            isNewCode: evalTriage.isNewCode,
            custoAnterior: evalTriage.custoAnterior,
            custoAtual: evalTriage.custoAtual,
            variacaoCustoPct: evalTriage.variacaoCustoPct,
            ipiAnterior: evalTriage.ipiAnterior,
            ipiAtual: evalTriage.ipiAtual,
            custoFinalAtual: evalTriage.custoFinalAtual,
          });
        }
      }

      if (telegramItems.length > 0) {
        telegramInvoices.push({
          numeroNf,
          fornecedor: inv.fornecedor || "Fornecedor não informado",
          items: telegramItems,
        });
      }
    }

    // 5. Gravações em LOTE enxutas (zero texto bruto salvo!)
    if (historicoRowsToUpsert.length > 0) {
      const { error: histErr } = await admin
        .from("protheus_custos_historico")
        .upsert(historicoRowsToUpsert, {
          onConflict: "organization_id,codigo_material,numero_nf",
        });

      if (histErr) {
        return NextResponse.json(
          { ok: false, error: `Erro ao gravar histórico: ${histErr.message}` },
          { status: 500 }
        );
      }
    }

    const triagemBatch = Array.from(triagemRowsToUpsert.values());
    if (triagemBatch.length > 0) {
      const { error: triErr } = await admin
        .from("protheus_custos_triagem")
        .upsert(triagemBatch, {
          onConflict: "organization_id,codigo_material",
        });

      if (triErr) {
        return NextResponse.json(
          { ok: false, error: `Erro ao gravar triagem: ${triErr.message}` },
          { status: 500 }
        );
      }
    }

    const firstInv = invoices[0];
    await admin.from("protheus_boletins_processados").insert({
      organization_id: organizationId,
      message_id: payload.messageId,
      numero_nf: firstInv?.numeroNf || null,
      fornecedor: firstInv?.fornecedor || null,
      data_entrada: firstInv?.dataEntradaIso || fallbackDate,
      total_itens: totalExtractedItems,
    });

    // 6. Notificação consolidada no Telegram quando houver ao menos 1 item novo ou alterado
    const telegramOutcome =
      telegramInvoices.length > 0
        ? await sendTelegramProtheusNotification(telegramInvoices)
        : { sent: false, reason: "no_changes" };

    const alertsCount = telegramInvoices.reduce(
      (acc, inv) => acc + inv.items.length,
      0
    );

    return NextResponse.json({
      ok: true,
      alreadyProcessed: false,
      messageId: payload.messageId,
      invoicesParsed: invoices.length,
      totalItens: totalExtractedItems,
      alertsGenerated: alertsCount,
      telegramSent: telegramOutcome.sent,
      telegramReason: telegramOutcome.reason ?? null,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro interno ao processar Boletim de Entrada.",
      },
      { status: 500 }
    );
  }
}
