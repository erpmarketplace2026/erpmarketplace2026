import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { safeEqual } from "@/lib/security/crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  evaluateBoletimCostComparison,
  parseBoletimEntradaText,
} from "@/lib/boletim/boletim-parser";
import { resolveBoletimTextsFromPayload } from "@/lib/boletim/pdf-extractor";
import {
  sendTelegramCostAlertsNotification,
  type TelegramCostAlertItem,
} from "@/lib/boletim/telegram-notifier";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const boletimAttachmentSchema = z.object({
  nome: z.string().default(""),
  mimeType: z.string().default(""),
  texto: z.string().nullable().optional(),
  base64: z.string().nullable().optional(),
});

const boletimWebhookPayloadSchema = z.object({
  messageId: z.string().trim().min(1, "messageId obrigatório."),
  assunto: z.string().default(""),
  remetente: z.string().default(""),
  dataRecebimento: z.string().default(""),
  corpoTexto: z.string().default(""),
  anexos: z.array(boletimAttachmentSchema).default([]),
});

function verifyBoletimApiKey(providedKey: string | null): boolean {
  const expectedKey = (process.env.BOLETIM_WEBHOOK_API_KEY ?? "").trim();
  const provided = (providedKey ?? "").trim();
  if (!expectedKey || !provided) return false;
  return safeEqual(provided, expectedKey);
}

async function resolveTargetOrganizationId(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  headerOrgId: string | null
): Promise<string | null> {
  const explicitOrgId =
    headerOrgId?.trim() || process.env.BOLETIM_ORGANIZATION_ID?.trim() || "";

  if (explicitOrgId) {
    const { data } = await admin
      .from("organizations")
      .select("id")
      .eq("id", explicitOrgId)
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

export async function POST(request: NextRequest) {
  // 1. Autenticação estrita via x-api-key em tempo constante
  const providedApiKey = request.headers.get("x-api-key");
  if (!verifyBoletimApiKey(providedApiKey)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = boletimWebhookPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ||
          "Payload inválido no webhook de Boletim de Entrada.",
      },
      { status: 400 }
    );
  }

  const payload = parsed.data;
  const admin = createSupabaseAdminClient();

  try {
    const organizationId = await resolveTargetOrganizationId(
      admin,
      request.headers.get("x-organization-id")
    );
    if (!organizationId) {
      return NextResponse.json(
        { ok: false, error: "Organização destino não encontrada no ERP." },
        { status: 500 }
      );
    }

    // 2. Idempotência por (organization_id, message_id)
    const { data: alreadyRow, error: checkErr } = await admin
      .from("boletins_entrada_processados")
      .select("id, alertas_gerados, itens_extraidos")
      .eq("organization_id", organizationId)
      .eq("message_id", payload.messageId)
      .maybeSingle();

    if (checkErr && (checkErr.code === "42P01" || checkErr.code === "PGRST205")) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Tabelas de Boletim de Entrada ainda não aplicadas no Supabase. Execute a migration 20261230100000_create_boletim_alertas_custo.sql.",
        },
        { status: 503 }
      );
    }

    if (alreadyRow) {
      return NextResponse.json({
        ok: true,
        alreadyProcessed: true,
        messageId: payload.messageId,
        itemsExtracted: alreadyRow.itens_extraidos,
        alertsCreated: alreadyRow.alertas_gerados,
      });
    }

    // 3. Extrai textos de corpoTexto, anexos .txt e anexos .pdf (base64)
    const textSources = await resolveBoletimTextsFromPayload({
      corpoTexto: payload.corpoTexto,
      anexos: payload.anexos,
    });

    const parsedInvoices = textSources.flatMap((txt) =>
      parseBoletimEntradaText(txt)
    );

    // Deduplica notas caso o mesmo boletim tenha vindo no corpo E no anexo
    const uniqueInvoicesMap = new Map<string, (typeof parsedInvoices)[number]>();
    for (const inv of parsedInvoices) {
      const invKey = `${inv.numeroNf}|${inv.fornecedor}|${inv.itens.length}`;
      if (!uniqueInvoicesMap.has(invKey)) {
        uniqueInvoicesMap.set(invKey, inv);
      }
    }
    const invoices = Array.from(uniqueInvoicesMap.values());

    const allCodes = Array.from(
      new Set(
        invoices.flatMap((inv) =>
          inv.itens.map((it) => it.codigoMaterial.trim().toUpperCase())
        )
      )
    );

    if (allCodes.length === 0) {
      await admin.from("boletins_entrada_processados").insert({
        organization_id: organizationId,
        message_id: payload.messageId,
        numero_nf: null,
        fornecedor: null,
        assunto: payload.assunto || null,
        remetente: payload.remetente || null,
        data_recebimento: payload.dataRecebimento
          ? new Date(payload.dataRecebimento).toISOString()
          : null,
        itens_extraidos: 0,
        alertas_gerados: 0,
        telegram_notificado: false,
      });

      return NextResponse.json({
        ok: true,
        alreadyProcessed: false,
        messageId: payload.messageId,
        itemsExtracted: 0,
        alertsCreated: 0,
        note: "Nenhum item tabular de Boletim de Entrada encontrado no payload.",
      });
    }

    // 4. Consulta em LOTE produtos e vínculos De-Para no ERP (zero N+1!)
    const [linksRes, byCodeRes, bySkuRes] = await Promise.all([
      admin
        .from("pricing_code_links")
        .select("internal_product_id, external_code")
        .eq("organization_id", organizationId)
        .eq("external_system", "protheus")
        .eq("link_status", "confirmed")
        .in("external_code", allCodes),
      admin
        .from("erp_products")
        .select("id, code, sku, name, manual_cost, total_cost")
        .eq("organization_id", organizationId)
        .in("code", allCodes),
      admin
        .from("erp_products")
        .select("id, code, sku, name, manual_cost, total_cost")
        .eq("organization_id", organizationId)
        .in("sku", allCodes),
    ]);

    const linkedProdIds = Array.from(
      new Set(
        (linksRes.data ?? [])
          .map((l: any) => l.internal_product_id)
          .filter(Boolean)
          .map((id: any) => String(id))
      )
    );

    const extraLinkedProdsRes =
      linkedProdIds.length > 0
        ? await admin
            .from("erp_products")
            .select("id, code, sku, name, manual_cost, total_cost")
            .eq("organization_id", organizationId)
            .in("id", linkedProdIds)
        : { data: [] };

    interface ErpProdLite {
      id: string;
      code: string;
      sku: string;
      name: string;
      manualCost: number;
      totalCost: number;
    }

    const prodById = new Map<string, ErpProdLite>();
    const prodByCode = new Map<string, ErpProdLite>();
    const prodBySku = new Map<string, ErpProdLite>();

    for (const raw of [
      ...(byCodeRes.data ?? []),
      ...(bySkuRes.data ?? []),
      ...(extraLinkedProdsRes.data ?? []),
    ]) {
      const p: ErpProdLite = {
        id: String(raw.id),
        code: String(raw.code || "").trim().toUpperCase(),
        sku: String(raw.sku || "").trim().toUpperCase(),
        name: String(raw.name || ""),
        manualCost: Number(raw.manual_cost || 0),
        totalCost: Number(raw.total_cost || 0),
      };
      prodById.set(p.id, p);
      if (p.code) prodByCode.set(p.code, p);
      if (p.sku) prodBySku.set(p.sku, p);
    }

    const linkCodeToProdId = new Map<string, string>();
    for (const l of linksRes.data ?? []) {
      const extCode = String(l.external_code || "").trim().toUpperCase();
      if (extCode && l.internal_product_id) {
        linkCodeToProdId.set(extCode, String(l.internal_product_id));
      }
    }

    // 5. Busca em LOTE os custos/IPI atuais em `pricing_product_costs`
    const allMatchedProdIds = Array.from(prodById.keys());
    const costsRes =
      allMatchedProdIds.length > 0
        ? await admin
            .from("pricing_product_costs")
            .select("product_id, cost_amount, ipi_pct_points")
            .eq("organization_id", organizationId)
            .in("product_id", allMatchedProdIds)
        : { data: [] };

    const pricingCostByProdId = new Map<
      string,
      { costAmount: number | null; ipiPctPoints: number | null }
    >();
    for (const c of costsRes.data ?? []) {
      pricingCostByProdId.set(String(c.product_id), {
        costAmount: c.cost_amount != null ? Number(c.cost_amount) : null,
        ipiPctPoints: c.ipi_pct_points != null ? Number(c.ipi_pct_points) : null,
      });
    }

    // 6. Avalia cada item extraído (NUNCA altera custos automaticamente!)
    const alertRowsToInsert: Array<Record<string, unknown>> = [];
    const telegramAlerts: TelegramCostAlertItem[] = [];
    let totalItemsCount = 0;

    for (const inv of invoices) {
      for (const item of inv.itens) {
        totalItemsCount += 1;
        const codeKey = item.codigoMaterial.trim().toUpperCase();
        const linkedId = linkCodeToProdId.get(codeKey);
        const matchedProd =
          (linkedId ? prodById.get(linkedId) : undefined) ??
          prodByCode.get(codeKey) ??
          prodBySku.get(codeKey) ??
          null;

        const pricingCost = matchedProd
          ? pricingCostByProdId.get(matchedProd.id)
          : undefined;

        const previousCost = matchedProd
          ? pricingCost?.costAmount != null && pricingCost.costAmount > 0
            ? pricingCost.costAmount
            : matchedProd.manualCost > 0
            ? matchedProd.manualCost
            : matchedProd.totalCost > 0
            ? matchedProd.totalCost
            : null
          : null;

        const previousIpi = matchedProd
          ? pricingCost?.ipiPctPoints != null
            ? pricingCost.ipiPctPoints
            : 0
          : null;

        const evaluation = evaluateBoletimCostComparison({
          produtoId: matchedProd?.id ?? null,
          custoAnterior: previousCost,
          ipiAnterior: previousIpi,
          custoNovo: item.custoUnitarioReal,
          ipiNovo: item.ipiPct,
        });

        if (!evaluation.shouldAlert) {
          continue;
        }

        alertRowsToInsert.push({
          organization_id: organizationId,
          message_id: payload.messageId,
          numero_nf: inv.numeroNf || "",
          fornecedor: inv.fornecedor || "",
          codigo_material: codeKey,
          descricao: item.descricao,
          unidade: item.unidade || null,
          ncm: item.ncm || null,
          quantidade_total: item.quantidadeTotal,
          valor_total_nf: item.valorTotalNf,
          produto_id: matchedProd?.id ?? null,
          custo_anterior: evaluation.custoAnterior,
          ipi_anterior: evaluation.ipiAnterior,
          custo_novo: evaluation.custoNovo,
          ipi_novo: evaluation.ipiNovo,
          custo_final_anterior: evaluation.custoFinalAnterior,
          custo_final_novo: evaluation.custoFinalNovo,
          variacao_percentual: evaluation.variacaoPercentual,
          tipo: evaluation.tipo,
          status: "pendente",
        });

        telegramAlerts.push({
          numeroNf: inv.numeroNf || "",
          fornecedor: inv.fornecedor || "",
          codigoMaterial: codeKey,
          descricao: item.descricao,
          tipo: evaluation.tipo,
          custoAnterior: evaluation.custoAnterior,
          ipiAnterior: evaluation.ipiAnterior,
          custoNovo: evaluation.custoNovo,
          ipiNovo: evaluation.ipiNovo,
          custoFinalAnterior: evaluation.custoFinalAnterior,
          custoFinalNovo: evaluation.custoFinalNovo,
          variacaoPercentual: evaluation.variacaoPercentual,
        });
      }
    }

    if (alertRowsToInsert.length > 0) {
      const { error: insertAlertsErr } = await admin
        .from("alertas_custo")
        .upsert(alertRowsToInsert, {
          onConflict: "organization_id,message_id,numero_nf,codigo_material",
        });

      if (insertAlertsErr) {
        return NextResponse.json(
          {
            ok: false,
            error: `Falha ao gravar alertas_custo: ${insertAlertsErr.message}`,
          },
          { status: 500 }
        );
      }
    }

    // 7. Notificação consolidada no Telegram (apenas se houver >= 1 alerta)
    const telegramOutcome =
      telegramAlerts.length > 0
        ? await sendTelegramCostAlertsNotification(telegramAlerts)
        : { sent: false, reason: "no_alerts" };

    // 8. Registra o boletim como processado para idempotência
    const firstInv = invoices[0];
    const parsedRecvTs = Date.parse(payload.dataRecebimento);
    await admin.from("boletins_entrada_processados").insert({
      organization_id: organizationId,
      message_id: payload.messageId,
      numero_nf: firstInv?.numeroNf || null,
      fornecedor: firstInv?.fornecedor || null,
      assunto: payload.assunto || null,
      remetente: payload.remetente || null,
      data_recebimento: Number.isFinite(parsedRecvTs)
        ? new Date(parsedRecvTs).toISOString()
        : null,
      itens_extraidos: totalItemsCount,
      alertas_gerados: alertRowsToInsert.length,
      telegram_notificado: telegramOutcome.sent,
    });

    return NextResponse.json({
      ok: true,
      alreadyProcessed: false,
      messageId: payload.messageId,
      invoicesParsed: invoices.length,
      itemsExtracted: totalItemsCount,
      alertsCreated: alertRowsToInsert.length,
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
