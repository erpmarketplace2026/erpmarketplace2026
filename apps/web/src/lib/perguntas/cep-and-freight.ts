/**
 * Módulo puro de detecção de CEP, intenção de cotação de frete, geração de respostas
 * e contrato extensível para futura integração automática com APIs de transportadoras
 * (Rodonaves, Braspress, Jadlog, Frenet, Melhor Envio, etc.).
 */

export interface FreightIntentDetection {
  isFreightQuestion: boolean;
  detectedCep: string | null; // 8 dígitos puros (ex: "78600086")
  formattedCep: string | null; // "78600-086"
  detectedQuantity: number | null;
  matchedKeywords: string[];
}

export interface CepAddressInfo {
  cep: string;
  formattedCep: string;
  uf: string;
  city: string;
  neighborhood: string | null;
  street: string | null;
  source: "viacep" | "brasilapi";
}

export interface CarrierPackageDimension {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  quantity: number;
}

/**
 * Contrato padrão para futura integração automática com APIs de transportadoras.
 * Qualquer adaptador futuro (Rodonaves, Braspress, Jadlog, Frenet, etc.) implementa esta interface.
 */
export interface CarrierQuoteRequest {
  originCep: string;
  destinationCep: string;
  declaredValueRs: number;
  packages: CarrierPackageDimension[];
  itemTitle?: string;
  sku?: string | null;
}

export interface CarrierQuoteOption {
  carrierName: string;
  serviceName: string;
  priceRs: number;
  deliveryBusinessDays: number;
  quoteCode: string | null;
  validUntilIso?: string | null;
  source: "manual" | "carrier_api";
}

export interface CarrierQuoteProvider {
  readonly providerId: string;
  readonly displayName: string;
  quote(request: CarrierQuoteRequest): Promise<CarrierQuoteOption[]>;
}

export interface QuickReplyTemplate {
  id: string;
  title: string;
  category: "frete" | "estoque" | "fiscal" | "geral";
  body: string;
  isDefault?: boolean;
}

export const DEFAULT_QUICK_REPLY_TEMPLATES: QuickReplyTemplate[] = [
  {
    id: "tpl-frete-cotado",
    title: "Frete Cotado (Transportadora)",
    category: "frete",
    isDefault: true,
    body: "{saudacao} {nome}! O valor do frete de {produto} para o CEP {cep} ({uf} - {cidade}) é de R$ {valor_frete}, com previsão de entrega de {prazo} dias úteis após o pagamento do frete.{cotacao_sufixo}",
  },
  {
    id: "tpl-pedir-cep",
    title: "Solicitar CEP e Quantidade",
    category: "frete",
    isDefault: true,
    body: "{saudacao} {nome}! Para cotarmos o valor exato e prazo do frete na transportadora, por gentileza informe seu CEP e a quantidade desejada.",
  },
  {
    id: "tpl-pronta-entrega",
    title: "Pronta Entrega / Envio Rápido",
    category: "estoque",
    isDefault: true,
    body: "{saudacao} {nome}! Sim, temos a pronta entrega com envio rápido e emissão de Nota Fiscal (NF-e). Aguardamos sua compra!",
  },
  {
    id: "tpl-nf-garantia",
    title: "Nota Fiscal e Garantia",
    category: "fiscal",
    isDefault: true,
    body: "{saudacao} {nome}! Todos os nossos produtos são novos, originais, acompanham Nota Fiscal (NF-e) e possuem garantia de fábrica. Qualquer dúvida estamos à disposição!",
  },
];

const FREIGHT_KEYWORDS: Array<{ label: string; regex: RegExp }> = [
  { label: "cep", regex: /\bcep\b/i },
  { label: "frete", regex: /\bfrete\b/i },
  { label: "envio", regex: /\b(?:enviam|envia|envio|enviar|despacha|despacham)\b/i },
  { label: "entrega", regex: /\b(?:entrega|entregam|chega|chegaria|prazo)\b/i },
  { label: "transportadora", regex: /\b(?:transportadora|transporte|rodovi[aá]rio)\b/i },
  { label: "custo_envio", regex: /\b(?:quanto\s+fica|qual\s+[eé]\s+o\s+custo|valor\s+do\s+envio)\b/i },
];

export function formatCep(rawDigits: string): string {
  const digits = rawDigits.replace(/\D/g, "").slice(0, 8);
  if (digits.length !== 8) return digits;
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
}

/**
 * Extrai o primeiro CEP brasileiro válido (8 dígitos) do texto de uma pergunta,
 * suportando `78600086`, `78600-086`, `78.600-086` e `78600 086`, sem confundir
 * com números de telefone (10-11 dígitos) ou códigos MLB.
 */
export function extractCepFromQuestionText(text: string): string | null {
  if (!text) return null;

  // 1. Formato explicitamente pontuado: 78.600-086 ou 78600-086 ou 78600 086
  const formattedMatch = text.match(/(?<!\d)(\d{2})\.?(\d{3})[-\s](\d{3})(?!\d)/);
  if (formattedMatch) {
    const digits = `${formattedMatch[1]}${formattedMatch[2]}${formattedMatch[3]}`;
    if (digits !== "00000000") return digits;
  }

  // 2. 8 dígitos contínuos isolados (não colados em letras como MLB12345678 ou outros dígitos)
  const plainMatches = Array.from(text.matchAll(/(?<![A-Za-z0-9])(\d{8})(?![A-Za-z0-9])/g));
  for (const m of plainMatches) {
    const candidate = m[1];
    if (candidate === "00000000") continue;
    // Evita anos/datas no formato DDMMAAAA quando não há menção a CEP/frete
    return candidate;
  }

  return null;
}

export function extractRequestedQuantity(text: string): number | null {
  if (!text) return null;
  const match = text.match(
    /\b(\d{1,3})\s*(?:unid(?:ades?)?|p[çc]s?|pe[çc]as?|placas?|m[óo]dulos?|kits?|itens?|unidades?)\b/i
  );
  if (!match) return null;
  const qty = Number(match[1]);
  return Number.isInteger(qty) && qty > 0 && qty <= 999 ? qty : null;
}

export function detectFreightIntent(text: string): FreightIntentDetection {
  const detectedCep = extractCepFromQuestionText(text);
  const matchedKeywords: string[] = [];

  for (const kw of FREIGHT_KEYWORDS) {
    if (kw.regex.test(text)) {
      matchedKeywords.push(kw.label);
    }
  }

  const isFreightQuestion = Boolean(detectedCep) || matchedKeywords.length > 0;

  return {
    isFreightQuestion,
    detectedCep,
    formattedCep: detectedCep ? formatCep(detectedCep) : null,
    detectedQuantity: extractRequestedQuantity(text),
    matchedKeywords,
  };
}

export function getGreetingByBrazilHour(date = new Date()): "Bom dia" | "Boa tarde" | "Boa noite" {
  const hourStr = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "numeric",
    hour12: false,
  }).format(date);
  const hour = Number(hourStr);
  if (hour >= 5 && hour < 12) return "Bom dia";
  if (hour >= 12 && hour < 18) return "Boa tarde";
  return "Boa noite";
}

export function extractBuyerFirstName(rawName?: string | null): string {
  if (!rawName) return "";
  const clean = rawName.trim();
  if (!clean) return "";
  const first = clean.split(/\s+/)[0] || "";
  if (!first) return "";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

export function formatCurrencyValuePtBr(raw: string | number): string {
  const num =
    typeof raw === "number"
      ? raw
      : Number(String(raw).trim().replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(num) || num < 0) return "0,00";
  return num.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function buildFreightAnswerText(params: {
  buyerFirstName?: string | null;
  productLabel: string;
  cep: string;
  uf?: string | null;
  city?: string | null;
  freightPriceRs: string | number;
  deliveryBusinessDays: string | number;
  quoteCode?: string | null;
  greeting?: string;
}): string {
  const greeting = params.greeting || getGreetingByBrazilHour();
  const namePart = params.buyerFirstName?.trim()
    ? ` ${params.buyerFirstName.trim()}`
    : "";
  const formattedCep = formatCep(params.cep);
  const locationPart =
    params.uf && params.city
      ? ` (${params.uf.toUpperCase()} - ${params.city})`
      : params.city
      ? ` (${params.city})`
      : "";
  const priceStr = formatCurrencyValuePtBr(params.freightPriceRs);
  const daysRaw = String(params.deliveryBusinessDays || "").replace(/\D/g, "");
  const daysPadded = daysRaw ? daysRaw.padStart(2, "0") : "07";
  const quoteSuffix = params.quoteCode?.trim()
    ? ` Cotação ${params.quoteCode.trim().toUpperCase()}.`
    : "";

  return `${greeting}${namePart}! O valor do frete de ${params.productLabel.trim()} para o CEP ${formattedCep}${locationPart} é de R$ ${priceStr}, com previsão de entrega de ${daysPadded} dias úteis após o pagamento do frete.${quoteSuffix}`;
}

export function interpolateQuickReplyTemplate(
  templateBody: string,
  vars: {
    buyerFirstName?: string | null;
    productLabel?: string | null;
    cep?: string | null;
    uf?: string | null;
    city?: string | null;
    freightPriceRs?: string | null;
    deliveryBusinessDays?: string | null;
    quoteCode?: string | null;
  }
): string {
  const greeting = getGreetingByBrazilHour();
  const firstName = vars.buyerFirstName?.trim() || "";
  const formattedCep = vars.cep ? formatCep(vars.cep) : "[CEP]";
  const quoteSuffix = vars.quoteCode?.trim()
    ? ` Cotação ${vars.quoteCode.trim().toUpperCase()}.`
    : "";

  return templateBody
    .replace(/\{saudacao\}/g, greeting)
    .replace(/\{nome\}/g, firstName)
    .replace(/\s+!/g, "!")
    .replace(/\{produto\}/g, vars.productLabel?.trim() || "este produto")
    .replace(/\{cep\}/g, formattedCep)
    .replace(/\{uf\}/g, vars.uf?.toUpperCase() || "UF")
    .replace(/\{cidade\}/g, vars.city || "Cidade")
    .replace(
      /\{valor_frete\}/g,
      vars.freightPriceRs ? formatCurrencyValuePtBr(vars.freightPriceRs) : "0,00"
    )
    .replace(
      /\{prazo\}/g,
      vars.deliveryBusinessDays
        ? String(vars.deliveryBusinessDays).replace(/\D/g, "").padStart(2, "0")
        : "07"
    )
    .replace(/\{cotacao_sufixo\}/g, quoteSuffix);
}

export const CARRIER_PRESETS = [
  "Translovato",
  "EJL",
  "LTSL (Parceira EJL) - para BA / SE / AL",
] as const;

const UF_NAMES: Record<string, string> = {
  AC: "Acre",
  AL: "Alagoas",
  AP: "Amapá",
  AM: "Amazonas",
  BA: "Bahia",
  CE: "Ceará",
  DF: "Distrito Federal",
  ES: "Espírito Santo",
  GO: "Goiás",
  MA: "Maranhão",
  MT: "Mato Grosso",
  MS: "Mato Grosso do Sul",
  MG: "Minas Gerais",
  PA: "Pará",
  PB: "Paraíba",
  PR: "Paraná",
  PE: "Pernambuco",
  PI: "Piauí",
  RJ: "Rio de Janeiro",
  RN: "Rio Grande do Norte",
  RS: "Rio Grande do Sul",
  RO: "Rondônia",
  RR: "Roraima",
  SC: "Santa Catarina",
  SP: "São Paulo",
  SE: "Sergipe",
  TO: "Tocantins",
};

export function formatStateUfFull(uf?: string | null): string {
  if (!uf) return "";
  const clean = uf.trim().toUpperCase();
  if (clean.includes(" - ")) return clean;
  const full = UF_NAMES[clean];
  return full ? `${clean} - ${full}` : clean;
}

export function parsePtBrMoney(raw: string | number | null | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : 0;
  if (raw == null) return 0;
  const s = String(raw).trim().replace(/^R\$\s*/i, "");
  if (!s) return 0;
  // Se contém vírgula, assume pt-BR (ponto = milhar, vírgula = decimal)
  const normalized = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export interface TwoStepFreightCalcResult {
  productInvoiceValue: number;
  freightQuote1Amount: number;
  fullInvoiceValue: number;
  freightQuote2Amount: number;
  marginPct: number;
  freightWithMarginAmount: number;
  suggestedInformedAmount: number;
}

/**
 * Calcula o fluxo de cotação em 2 etapas da planilha operacional:
 * 1) NF Cheia = Valor do Anúncio (somente produtos) + Frete Cot. 1
 * 2) Frete + 5% = (Frete Cot. 2 se informado, senão Cot. 1) × (1 + margem%)
 * 3) Frete informado ao cliente = arredondado para cima para o próximo real inteiro (Math.ceil)
 */
export function calculateTwoStepFreightQuote(params: {
  productInvoiceValue: number;
  freightQuote1Amount: number;
  freightQuote2Amount: number;
  marginPct?: number;
}): TwoStepFreightCalcResult {
  const productVal = round2(Math.max(0, Number(params.productInvoiceValue) || 0));
  const q1 = round2(Math.max(0, Number(params.freightQuote1Amount) || 0));
  const q2 = round2(Math.max(0, Number(params.freightQuote2Amount) || 0));
  const marginPct = Math.max(0, Math.min(100, Number(params.marginPct ?? 5) || 0));

  const fullInvoiceValue = round2(productVal + q1);
  const baseFreight = q2 > 0 ? q2 : q1;
  const freightWithMarginAmount = round2(baseFreight * (1 + marginPct / 100));
  const suggestedInformedAmount =
    freightWithMarginAmount > 0 ? Math.ceil(freightWithMarginAmount) : 0;

  return {
    productInvoiceValue: productVal,
    freightQuote1Amount: q1,
    fullInvoiceValue,
    freightQuote2Amount: q2,
    marginPct,
    freightWithMarginAmount,
    suggestedInformedAmount,
  };
}

export interface FreightQuoteCsvRow {
  quoteDate: string;
  carrierName: string;
  customerName: string | null;
  kitLabel: string;
  cep: string;
  city: string | null;
  stateUf: string | null;
  productInvoiceValue: number;
  freightQuote1Amount: number;
  deliveryBusinessDays: number | null;
  quote1Code: string | null;
  fullInvoiceValue: number;
  freightQuote2Amount: number;
  quote2Code: string | null;
  freightWithMarginAmount: number;
  freightInformedAmount: number;
}

function escapeCsvCell(val: string | number | null | undefined): string {
  const s = val == null ? "" : String(val);
  if (/[;"\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function formatDateBr(isoDate: string): string {
  const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate || "";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function buildFreightQuotesCsv(rows: FreightQuoteCsvRow[]): string {
  const headers = [
    "Data",
    "TRANSPORTADORA",
    "Cliente",
    "KIT",
    "CEP",
    "CIDADE",
    "ESTADO",
    "Valor da nota - Somente produtos (R$)",
    "FRETE R$ somente produtos (cot. 1)",
    "Prazo de entrega - Dias Uteis",
    "Numero Cotacao (cot. 1)",
    "Valor da nota - Anuncio + FRETE (R$)",
    "FRETE NF cheia (cot. 2) (R$)",
    "Numero Cotacao (cot. 2)",
    "VALOR (R$) FRETE (cot. 2 + 5%)",
    "Frete informado ao Cliente (R$)",
  ];

  const lines = [headers.map(escapeCsvCell).join(";")];
  for (const r of rows) {
    lines.push(
      [
        formatDateBr(r.quoteDate),
        r.carrierName,
        r.customerName ?? "",
        r.kitLabel,
        r.cep.replace(/\D/g, ""),
        r.city ?? "",
        formatStateUfFull(r.stateUf),
        formatCurrencyValuePtBr(r.productInvoiceValue),
        formatCurrencyValuePtBr(r.freightQuote1Amount),
        r.deliveryBusinessDays != null ? String(r.deliveryBusinessDays) : "",
        r.quote1Code ?? "",
        formatCurrencyValuePtBr(r.fullInvoiceValue),
        formatCurrencyValuePtBr(r.freightQuote2Amount),
        r.quote2Code ?? "",
        formatCurrencyValuePtBr(r.freightWithMarginAmount),
        formatCurrencyValuePtBr(r.freightInformedAmount),
      ]
        .map(escapeCsvCell)
        .join(";")
    );
  }
  // BOM UTF-8 para o Excel no Windows abrir acentos e R$ corretamente
  return `\uFEFF${lines.join("\r\n")}`;
}
