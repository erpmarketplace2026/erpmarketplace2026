import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  calculateTwoStepFreightQuote,
  formatStateUfFull,
} from "@/lib/perguntas/cep-and-freight";

export const dynamic = "force-dynamic";

const createQuoteSchema = z.object({
  quoteDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  channel: z.enum(["mercadolivre", "shopee", "manual"]).default("mercadolivre"),
  carrierName: z.string().trim().min(1).max(120).default("Translovato"),
  customerName: z.string().trim().max(160).nullable().optional(),
  kitLabel: z.string().trim().min(1).max(200),
  cep: z.string().trim().min(8).max(12),
  city: z.string().trim().max(120).nullable().optional(),
  stateUf: z.string().trim().max(60).nullable().optional(),
  listingItemId: z.string().trim().max(60).nullable().optional(),
  questionId: z.number().int().positive().nullable().optional(),
  productInvoiceValue: z.number().min(0).default(0),
  freightQuote1Amount: z.number().min(0).default(0),
  deliveryBusinessDays: z.number().int().min(0).max(120).nullable().optional(),
  informedDeliveryBusinessDays: z.number().int().min(0).max(120).nullable().optional(),
  quote1Code: z.string().trim().max(60).nullable().optional(),
  freightQuote2Amount: z.number().min(0).default(0),
  quote2Code: z.string().trim().max(60).nullable().optional(),
  marginPct: z.number().min(0).max(100).default(5),
  freightInformedAmount: z.number().min(0).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

function isMissingTableError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("freight_quotes_log") && (msg.includes("does not exist") || msg.includes("not find"))
  );
}

function isMissingInformedDaysColumnError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return (
    (code === "42703" || code === "PGRST204") &&
    msg.includes("informed_delivery_business_days")
  );
}

function mapRow(row: any) {
  return {
    id: String(row.id),
    quoteDate: String(row.quote_date),
    channel: String(row.channel || "mercadolivre"),
    carrierName: String(row.carrier_name || "Translovato"),
    customerName: row.customer_name ? String(row.customer_name) : null,
    kitLabel: String(row.kit_label || ""),
    cep: String(row.cep || ""),
    city: row.city ? String(row.city) : null,
    stateUf: row.state_uf ? String(row.state_uf) : null,
    listingItemId: row.listing_item_id ? String(row.listing_item_id) : null,
    questionId: row.question_id != null ? Number(row.question_id) : null,
    productInvoiceValue: Number(row.product_invoice_value || 0),
    freightQuote1Amount: Number(row.freight_quote1_amount || 0),
    deliveryBusinessDays:
      row.delivery_business_days != null ? Number(row.delivery_business_days) : null,
    quote1Code: row.quote1_code ? String(row.quote1_code) : null,
    fullInvoiceValue: Number(row.full_invoice_value || 0),
    freightQuote2Amount: Number(row.freight_quote2_amount || 0),
    quote2Code: row.quote2_code ? String(row.quote2_code) : null,
    marginPct: Number(row.margin_pct ?? 5),
    freightWithMarginAmount: Number(row.freight_with_margin_amount || 0),
    freightInformedAmount: Number(row.freight_informed_amount || 0),
    informedDeliveryBusinessDays:
      row.informed_delivery_business_days != null
        ? Number(row.informed_delivery_business_days)
        : null,
    notes: row.notes ? String(row.notes) : null,
    createdAt: String(row.created_at),
  };
}

export async function GET(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth?.organizationId) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  const sp = request.nextUrl.searchParams;
  const search = (sp.get("search") || "").trim();
  const carrier = (sp.get("carrier") || "").trim();
  const dateFrom = (sp.get("dateFrom") || "").trim();
  const dateTo = (sp.get("dateTo") || "").trim();
  const limit = Math.min(500, Math.max(10, Number(sp.get("limit") || 200) || 200));

  try {
    const admin = createSupabaseAdminClient();
    let query = admin
      .from("freight_quotes_log")
      .select("*")
      .eq("organization_id", auth.organizationId)
      .order("quote_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);

    if (carrier && carrier !== "all") {
      query = query.eq("carrier_name", carrier);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
      query = query.gte("quote_date", dateFrom);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      query = query.lte("quote_date", dateTo);
    }

    const { data, error } = await query;

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json({
          success: true,
          migrationPending: true,
          quotes: [],
        });
      }
      return NextResponse.json(
        { success: false, error: error.message || "Erro ao consultar cotações." },
        { status: 500 }
      );
    }

    let quotes = (data ?? []).map(mapRow);

    if (search) {
      const q = search.toLowerCase();
      const digits = search.replace(/\D/g, "");
      quotes = quotes.filter((row) => {
        return (
          (row.customerName || "").toLowerCase().includes(q) ||
          row.kitLabel.toLowerCase().includes(q) ||
          row.carrierName.toLowerCase().includes(q) ||
          (row.city || "").toLowerCase().includes(q) ||
          (row.stateUf || "").toLowerCase().includes(q) ||
          (row.quote1Code || "").toLowerCase().includes(q) ||
          (row.quote2Code || "").toLowerCase().includes(q) ||
          (digits.length >= 3 && row.cep.replace(/\D/g, "").includes(digits))
        );
      });
    }

    return NextResponse.json({
      success: true,
      migrationPending: false,
      quotes,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Erro ao carregar planilha de cotações.",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth?.organizationId) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  if (auth.role === "read_only") {
    return NextResponse.json(
      { success: false, error: "Perfil somente leitura não pode salvar cotações." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = createQuoteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Dados inválidos para salvar cotação.",
      },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const calc = calculateTwoStepFreightQuote({
    productInvoiceValue: input.productInvoiceValue,
    freightQuote1Amount: input.freightQuote1Amount,
    freightQuote2Amount: input.freightQuote2Amount,
    marginPct: input.marginPct,
  });

  const informedAmount =
    input.freightInformedAmount != null && input.freightInformedAmount > 0
      ? Math.round(input.freightInformedAmount * 100) / 100
      : calc.suggestedInformedAmount;

  const todayBr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
  }).format(new Date());

  try {
    const admin = createSupabaseAdminClient();
    const rowPayload = {
      organization_id: auth.organizationId,
      quote_date: input.quoteDate || todayBr,
      channel: input.channel,
      carrier_name: input.carrierName,
      customer_name: input.customerName || null,
      kit_label: input.kitLabel,
      cep: input.cep.replace(/\D/g, "").slice(0, 8),
      city: input.city || null,
      state_uf: input.stateUf ? formatStateUfFull(input.stateUf) : null,
      listing_item_id: input.listingItemId || null,
      question_id: input.questionId ?? null,
      product_invoice_value: calc.productInvoiceValue,
      freight_quote1_amount: calc.freightQuote1Amount,
      delivery_business_days: input.deliveryBusinessDays ?? null,
      quote1_code: input.quote1Code ? input.quote1Code.toUpperCase() : null,
      full_invoice_value: calc.fullInvoiceValue,
      freight_quote2_amount: calc.freightQuote2Amount,
      quote2_code: input.quote2Code ? input.quote2Code.toUpperCase() : null,
      margin_pct: calc.marginPct,
      freight_with_margin_amount: calc.freightWithMarginAmount,
      freight_informed_amount: informedAmount,
      informed_delivery_business_days:
        input.informedDeliveryBusinessDays ?? input.deliveryBusinessDays ?? null,
      notes: input.notes || null,
    };

    // Proteção anti-duplicidade: se já existir cotação salva para esta mesma pergunta (question_id),
    // atualiza o registro existente em vez de criar uma linha duplicada na planilha.
    let existingId: string | null = null;
    if (input.questionId != null) {
      let existingQuery = admin
        .from("freight_quotes_log")
        .select("id")
        .eq("question_id", input.questionId)
        .order("created_at", { ascending: false })
        .limit(1);

      if (auth.organizationId) {
        existingQuery = existingQuery.eq("organization_id", auth.organizationId);
      } else {
        existingQuery = existingQuery.eq("created_by", auth.userId);
      }

      const { data: existingRows, error: existingErr } = await existingQuery;
      if (existingErr) {
        if (isMissingTableError(existingErr)) {
          return NextResponse.json(
            {
              success: false,
              error:
                "Tabela freight_quotes_log ainda não foi aplicada no Supabase. Rode a migration 20261229110000_create_freight_quotes_log.sql.",
            },
            { status: 503 }
          );
        }
      } else if (existingRows && existingRows.length > 0) {
        existingId = String(existingRows[0].id);
      }
    }

    const executeWrite = async (payloadToSave: Record<string, unknown>) =>
      existingId
        ? admin
            .from("freight_quotes_log")
            .update(payloadToSave)
            .eq("id", existingId)
            .select("*")
            .single()
        : admin
            .from("freight_quotes_log")
            .insert({
              ...payloadToSave,
              created_by: auth.userId,
            })
            .select("*")
            .single();

    let { data, error } = await executeWrite(rowPayload);
    if (error && isMissingInformedDaysColumnError(error)) {
      const { informed_delivery_business_days: _omit, ...fallbackPayload } = rowPayload;
      const retry = await executeWrite(fallbackPayload);
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Tabela freight_quotes_log ainda não foi aplicada no Supabase. Rode a migration 20261229110000_create_freight_quotes_log.sql.",
          },
          { status: 503 }
        );
      }
      return NextResponse.json(
        { success: false, error: error.message || "Falha ao salvar cotação." },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        deduplicated: Boolean(existingId),
        quote: mapRow(data),
        message: existingId
          ? "Cotação atualizada na planilha (sem duplicar)!"
          : "Cotação salva na planilha com sucesso!",
      },
      { status: existingId ? 200 : 201 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Erro ao salvar cotação na planilha.",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await getAuthContext();
  if (!auth?.organizationId) {
    return NextResponse.json({ success: false, error: "Não autenticado." }, { status: 401 });
  }

  if (auth.role === "read_only") {
    return NextResponse.json(
      { success: false, error: "Perfil somente leitura não pode excluir cotações." },
      { status: 403 }
    );
  }

  const id = (request.nextUrl.searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json(
      { success: false, error: "Informe o ID da cotação." },
      { status: 400 }
    );
  }

  try {
    const admin = createSupabaseAdminClient();
    const { error } = await admin
      .from("freight_quotes_log")
      .delete()
      .eq("id", id)
      .eq("organization_id", auth.organizationId);

    if (error) {
      return NextResponse.json(
        { success: false, error: error.message || "Erro ao excluir cotação." },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, message: "Registro removido da planilha." });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Erro ao remover cotação.",
      },
      { status: 500 }
    );
  }
}
