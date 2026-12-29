import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import {
  buildTranslovatoQuotePayload,
  calculateTwoStepFreightQuote,
  DEFAULT_TRANSLOVATO_COMPANY,
  type TranslovatoQuoteApiPayload,
} from "@/lib/perguntas/cep-and-freight";

export const dynamic = "force-dynamic";

const translovatoQuoteRequestSchema = z.object({
  senderCnpj: z.string().trim().max(24).nullable().optional(),
  recipientDocument: z.string().trim().max(24).nullable().optional(),
  destinationCep: z.string().trim().min(8).max(12),
  destinationUf: z.string().trim().max(40).nullable().optional(),
  destinationCity: z.string().trim().max(120).nullable().optional(),
  invoiceValueRs: z.number().min(0.01, "Informe o valor da NF maior que zero."),
  totalWeightKg: z.number().min(0.01, "Informe o peso total (kg) maior que zero."),
  volumesQty: z.number().int().min(1).max(999),
  heightM: z.number().min(0.0001, "Informe a altura em metros."),
  widthM: z.number().min(0.0001, "Informe a largura em metros."),
  depthM: z.number().min(0.0001, "Informe a profundidade em metros."),
  productClassification: z.string().trim().max(120).nullable().optional(),
  erpProductCode: z.string().trim().max(80).nullable().optional(),
  erpProductSku: z.string().trim().max(80).nullable().optional(),
});

interface ExternalTranslovatoSingleQuote {
  priceRs: number;
  deliveryBusinessDays: number;
  quoteCode: string | null;
  cubageM3: number | null;
  cubedWeightKg: number | null;
}

async function callExternalTranslovatoApi(
  apiUrl: string,
  apiToken: string,
  payload: TranslovatoQuoteApiPayload
): Promise<ExternalTranslovatoSingleQuote> {
  const response = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: apiToken.startsWith("Bearer ") ? apiToken : `Bearer ${apiToken}`,
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  const raw = await response.json().catch(() => null);
  if (!response.ok || !raw) {
    throw new Error(
      raw?.message ||
        raw?.error ||
        `Falha na API Translovato (HTTP ${response.status}).`
    );
  }

  // Mapeamento flexível compatível com retornos padrão de webservices TMS/SSW/Translovato
  const priceRs = Number(
    raw.valorFrete ?? raw.freteTotal ?? raw.totalFreight ?? raw.priceRs ?? 0
  );
  const deliveryBusinessDays = Number(
    raw.prazoEntrega ?? raw.diasUteis ?? raw.deliveryBusinessDays ?? 7
  );
  const quoteCode =
    raw.numeroCotacao ?? raw.cotacao ?? raw.protocolo ?? raw.quoteCode ?? null;
  const cubageM3 =
    raw.cubagem != null ? Number(raw.cubagem) : raw.cubageM3 != null ? Number(raw.cubageM3) : null;
  const cubedWeightKg =
    raw.pesoCubado != null
      ? Number(raw.pesoCubado)
      : raw.cubedWeightKg != null
      ? Number(raw.cubedWeightKg)
      : null;

  if (!Number.isFinite(priceRs) || priceRs <= 0) {
    throw new Error("A API da Translovato retornou valor de frete inválido ou zerado.");
  }

  return {
    priceRs,
    deliveryBusinessDays:
      Number.isFinite(deliveryBusinessDays) && deliveryBusinessDays > 0
        ? Math.round(deliveryBusinessDays)
        : 7,
    quoteCode: quoteCode ? String(quoteCode).trim().toUpperCase() : null,
    cubageM3,
    cubedWeightKg,
  };
}

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext();
  if (!ctx) {
    return NextResponse.json(
      { success: false, error: "Não autenticado." },
      { status: 401 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = translovatoQuoteRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error:
          parsed.error.issues[0]?.message ||
          "Verifique CEP, Valor NF, Peso Total (kg) e Medidas em metros.",
      },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const senderCnpj =
    d.senderCnpj?.replace(/\D/g, "") ||
    process.env.TRANSLOVATO_SENDER_CNPJ ||
    DEFAULT_TRANSLOVATO_COMPANY.senderCnpjDigits;
  const senderLegalName =
    process.env.TRANSLOVATO_SENDER_NAME || DEFAULT_TRANSLOVATO_COMPANY.legalName;
  const collectCep =
    process.env.TRANSLOVATO_ORIGIN_CEP || DEFAULT_TRANSLOVATO_COMPANY.collectCepDigits;
  const collectStateUf =
    process.env.TRANSLOVATO_ORIGIN_UF || DEFAULT_TRANSLOVATO_COMPANY.collectStateUf;
  const collectCity =
    process.env.TRANSLOVATO_ORIGIN_CITY || DEFAULT_TRANSLOVATO_COMPANY.collectCity;
  const recipientDocument =
    d.recipientDocument?.replace(/\D/g, "") ||
    process.env.TRANSLOVATO_RECIPIENT_DOC ||
    senderCnpj;

  // Payload Etapa 1 + Etapa 2 + Etapa 4 (Cotação 1: somente produtos)
  const payloadQuote1 = buildTranslovatoQuotePayload({
    destinationCep: d.destinationCep,
    destinationUf: d.destinationUf,
    destinationCity: d.destinationCity,
    invoiceValueRs: d.invoiceValueRs,
    totalWeightKg: d.totalWeightKg,
    volumesQty: d.volumesQty,
    heightM: d.heightM,
    widthM: d.widthM,
    depthM: d.depthM,
    productClassification: d.productClassification,
    erpProductCode: d.erpProductCode,
    erpProductSku: d.erpProductSku,
    senderCnpj,
    senderLegalName,
    collectCep,
    collectStateUf,
    collectCity,
    recipientDocument,
  });

  const apiUrl = process.env.TRANSLOVATO_API_URL?.trim() || "";
  const apiToken = process.env.TRANSLOVATO_API_TOKEN?.trim() || "";

  if (!apiUrl || !apiToken) {
    return NextResponse.json({
      success: true,
      configured: false,
      message:
        "Contrato Translovato pronto! Assim que a Translovato liberar TRANSLOVATO_API_URL e TRANSLOVATO_API_TOKEN no .env, a Cotação 1 + Cotação 2 (NF Cheia) serão preenchidas em 1 clique. Enquanto isso, clique nos campos abaixo para copiar direto para o site.",
      previewPayloadQuote1: payloadQuote1,
    });
  }

  try {
    // Etapa A: Cotação 1 (Valor da NF = Valor Unitário × Quantidade)
    const q1 = await callExternalTranslovatoApi(apiUrl, apiToken, payloadQuote1);

    // Etapa B: Calcula NF Cheia = Produtos + Frete Cot. 1 e executa Cotação 2 automaticamente
    const prelimCalc = calculateTwoStepFreightQuote({
      productInvoiceValue: d.invoiceValueRs,
      freightQuote1Amount: q1.priceRs,
      freightQuote2Amount: 0,
      marginPct: 5,
    });

    const payloadQuote2 = buildTranslovatoQuotePayload({
      ...d,
      invoiceValueRs: prelimCalc.fullInvoiceValue,
      senderCnpj,
      senderLegalName,
      collectCep,
      collectStateUf,
      collectCity,
      recipientDocument,
    });

    const q2 = await callExternalTranslovatoApi(apiUrl, apiToken, payloadQuote2);
    const finalCalc = calculateTwoStepFreightQuote({
      productInvoiceValue: d.invoiceValueRs,
      freightQuote1Amount: q1.priceRs,
      freightQuote2Amount: q2.priceRs,
      marginPct: 5,
    });

    return NextResponse.json({
      success: true,
      configured: true,
      message: "Cotação em 2 etapas realizada automaticamente na API Translovato!",
      quote1: q1,
      quote2: {
        fullInvoiceValueRs: finalCalc.fullInvoiceValue,
        priceRs: q2.priceRs,
        quoteCode: q2.quoteCode,
      },
      suggestedInformedAmountRs: finalCalc.suggestedInformedAmount,
      previewPayloadQuote1: payloadQuote1,
    });
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro ao consultar API da Translovato.",
      },
      { status: 502 }
    );
  }
}
