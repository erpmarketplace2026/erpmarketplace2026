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
  detectedQuantityUnit?: "module" | "kit" | null;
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

export const FREIGHT_QUOTE_TEMPLATE_FOOTER = [
  "Aguardamos o seu pedido! Destacamos que, ao comprar conosco, você conta com o diferencial de ter acesso à nossa assistência técnica — muito elogiada e sempre pronta para ajudar caso precise. Além disso, todos os nossos produtos são originais, novos e acompanham nota fiscal.",
  "Atenção ao frete: enviamos por transportadora homologada com seguro total contra quebras. Nosso frete é diferenciado porque os painéis vão em embalagem reforçada de segurança. Evite dores de cabeça com trincas invisíveis no transporte!",
  "Gostou da cotação? Se encontrou um valor menor, nos avise. Se o concorrente emitir NF e garantia igual à nossa, tentaremos cobrir.",
  "Cobrimos orçamentos? Nem sempre, pois não economizamos na procedência e segurança do seu sistema solar.",
  "Se desejar acompanhar nossos novos produtos e promoções, basta clicar em Seguir em nossa página do Mercado Livre. Seu apoio é muito importante para nós!",
  "www.mercadolivre.com.br/pagina/segonline",
  "Agradecemos o contato e permanecemos à disposição. Grande abraço!",
].join("\n");

export const DEFAULT_QUICK_REPLY_TEMPLATES: QuickReplyTemplate[] = [
  {
    id: "tpl-frete-cotado",
    title: "Frete Cotado (Transportadora)",
    category: "frete",
    isDefault: true,
    body: `{saudacao} {nome}! O valor do frete de {quantidade} {modulo_ou_modulos} {produto} para o CEP {cep} ({cidade} - {uf}) é de R$ {valor_frete}, com previsão de entrega de {prazo} dias úteis após o pagamento do frete.{cotacao_sufixo}\n${FREIGHT_QUOTE_TEMPLATE_FOOTER}`,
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

export function extractRequestedQuantityDetail(
  text: string
): { quantity: number; unit: "module" | "kit" } | null {
  if (!text) return null;

  // 1. Prioriza quantidade explícita em módulos/placas/painéis/peças
  // (ex.: "de 2 kits, ou seja, 4 módulos de 600W" -> 4 módulos, nunca multiplica duas vezes!)
  const moduleMatch = text.match(
    /\b(\d{1,3})\s*(?:placas?|pain[eé]is|painel|m[óo]dulos?|pe[çc]as?|p[çc]s?|unid(?:ades?)?|itens?)\b/i
  );
  if (moduleMatch) {
    const qty = Number(moduleMatch[1]);
    if (Number.isInteger(qty) && qty > 0 && qty <= 999) {
      return { quantity: qty, unit: "module" };
    }
  }

  // 2. Se pediu apenas em "kits" / "combos" / "conjuntos", sinaliza unidade "kit"
  // para que o resolvedor multiplique pela quantidade de placas do anúncio (ex.: 2 kits × 2 placas = 4)
  const kitMatch = text.match(/\b(\d{1,3})\s*(?:kits?|combos?|conjuntos?|lotes?)\b/i);
  if (kitMatch) {
    const qty = Number(kitMatch[1]);
    if (Number.isInteger(qty) && qty > 0 && qty <= 999) {
      return { quantity: qty, unit: "kit" };
    }
  }

  return null;
}

export function extractRequestedQuantity(text: string): number | null {
  return extractRequestedQuantityDetail(text)?.quantity ?? null;
}

/**
 * Extrai a quantidade de placas/módulos/painéis declarada no título do anúncio
 * (ex: "02 Placas Energia Solar...", "03 Painel Módulo...", "Kit com 4 Placas 600W", "2x Placa Solar"),
 * sem confundir com potência (600W), voltagem (220V) ou frequência (433MHz).
 */
export function extractListingTitleQuantity(title?: string | null): number | null {
  if (!title) return null;
  const clean = title.trim();
  if (!clean) return null;

  const patterns: RegExp[] = [
    // "02 Placas ...", "03 Painel ...", "4 Painéis ...", "10 Módulos ..."
    /(?:^|\b(?:kit|pack|combo|conjunto|lote)\s+(?:com\s+|c\/\s*)?|\b)(\d{1,2})\s*(?:x\s*)?(?:placas?|pain[eé]is|painel|m[óo]dulos?|unid(?:ades?)?|pe[çc]as?|p[çc]s?)\b/i,
    // "2x Placa ...", "04 x Módulo ..."
    /\b(\d{1,2})\s*x\s*(?:placa|painel|m[óo]dulo|solar|fotovoltaic)/i,
  ];

  for (const regex of patterns) {
    const m = clean.match(regex);
    if (!m) continue;
    const qty = Number(m[1]);
    if (Number.isInteger(qty) && qty >= 1 && qty <= 99) {
      return qty;
    }
  }

  return null;
}

/**
 * Resolve a quantidade inicial e o preço unitário por módulo para a cotação de frete:
 * - Prioriza a quantidade mencionada na pergunta; se não houver, usa a quantidade do título do anúncio (ex: "02 Placas").
 * - Se o título já for um kit com mais de 1 placa (ex: "02 Placas" por R$ 1.665,99), divide o preço do anúncio
 *   pela quantidade do kit para que (Preço Unit. × Qtd) não duplique o Valor da NF!
 */
export function resolveInitialFreightQuoteValues(params: {
  questionQuantity?: number | null;
  questionQuantityUnit?: "module" | "kit" | null;
  listingTitle?: string | null;
  listingPriceRs?: number | null;
}): {
  quantity: number;
  titleQuantity: number | null;
  unitPriceRs: number | null;
} {
  const titleQuantity = extractListingTitleQuantity(params.listingTitle);
  const questionQty =
    params.questionQuantity != null &&
    Number.isInteger(params.questionQuantity) &&
    params.questionQuantity > 0
      ? params.questionQuantity
      : null;

  let quantity = 1;
  if (questionQty !== null) {
    if (
      params.questionQuantityUnit === "kit" &&
      titleQuantity !== null &&
      titleQuantity > 1
    ) {
      quantity = Math.min(999, questionQty * titleQuantity);
    } else {
      quantity = questionQty;
    }
  } else if (titleQuantity !== null) {
    quantity = titleQuantity;
  }

  let unitPriceRs: number | null =
    params.listingPriceRs != null &&
    Number.isFinite(params.listingPriceRs) &&
    params.listingPriceRs > 0
      ? params.listingPriceRs
      : null;

  if (unitPriceRs !== null && titleQuantity && titleQuantity > 1) {
    unitPriceRs = Math.round((unitPriceRs / titleQuantity) * 100) / 100;
  }

  return {
    quantity,
    titleQuantity,
    unitPriceRs,
  };
}

export function detectFreightIntent(text: string): FreightIntentDetection {
  const detectedCep = extractCepFromQuestionText(text);
  const qtyDetail = extractRequestedQuantityDetail(text);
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
    detectedQuantity: qtyDetail?.quantity ?? null,
    detectedQuantityUnit: qtyDetail?.unit ?? null,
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

/**
 * Extrai apenas o 1º nome humano para saudação (ex: "Rafael Soares (SORA1605827)" -> "Rafael").
 * Rejeita automaticamente códigos/apelidos com números ou símbolos (ex: "SORA1605827" -> "").
 */
export function extractBuyerFirstName(
  rawName?: string | null,
  options?: { isNicknameOnly?: boolean }
): string {
  if (!rawName || options?.isNicknameOnly) return "";
  // Remove sufixos entre parênteses como "(SORA1605827)" copiados da tela do ML
  const withoutParens = rawName.replace(/\([^)]*\)/g, " ").trim();
  if (!withoutParens) return "";

  const first = withoutParens.split(/[\s|,;-]+/)[0]?.trim() || "";
  if (first.length < 2) return "";
  // Nunca usa códigos alfanuméricos ou apelidos com símbolos como nome do cliente
  if (/[\d_.@/]/.test(first)) return "";
  // Mantém apenas letras (incluindo acentos pt-BR)
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ]+$/.test(first)) return "";

  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

/**
 * Formata a identificação completa para salvar na coluna "Cliente" da planilha
 * (ex: "Rafael (SORA1605827)" — mesmo padrão "Vanessa (VANASEIXAS)").
 */
export function formatCustomerDisplayForSheet(params: {
  realOrTypedName?: string | null;
  nickname?: string | null;
}): string | null {
  const cleanReal = (params.realOrTypedName ?? "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleanNick = (params.nickname ?? "").trim();

  if (cleanReal && cleanNick && cleanReal.toUpperCase() !== cleanNick.toUpperCase()) {
    return `${cleanReal} (${cleanNick})`;
  }
  return cleanReal || cleanNick || null;
}

/**
 * Atualiza ao vivo a saudação inicial de um texto já montado quando o operador
 * digita ou altera o nome do cliente (ex: "Bom dia! O valor..." -> "Bom dia Rafael! O valor...").
 */
export function replaceGreetingBuyerFirstName(
  currentText: string,
  newFirstName: string
): string {
  if (!currentText.trim()) return currentText;
  const cleanFirst = extractBuyerFirstName(newFirstName);
  return currentText.replace(
    /^(Bom dia|Boa tarde|Boa noite)(?:\s+[^!\n]{1,40})?!/i,
    (_, greetingWord: string) => {
      const normalizedGreeting =
        greetingWord.charAt(0).toUpperCase() + greetingWord.slice(1).toLowerCase();
      return cleanFirst
        ? `${normalizedGreeting} ${cleanFirst}!`
        : `${normalizedGreeting}!`;
    }
  );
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

export function normalizeModuleQuantity(raw?: number | string | null): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.min(999, Math.floor(raw));
  }
  const digits = String(raw ?? "").replace(/\D/g, "");
  const parsed = Number(digits);
  if (Number.isInteger(parsed) && parsed >= 1) {
    return Math.min(999, parsed);
  }
  return 1;
}

export function formatModuleQuantityParts(raw?: number | string | null): {
  quantity: number;
  paddedQuantity: string;
  unitLabel: "módulo" | "módulos";
} {
  const quantity = normalizeModuleQuantity(raw);
  return {
    quantity,
    paddedQuantity: String(quantity).padStart(2, "0"),
    unitLabel: quantity === 1 ? "módulo" : "módulos",
  };
}

/**
 * Extrai a potência (ex: "600W") quando o título do anúncio é de módulo/painel solar,
 * evitando repetição como "01 módulo Placa Solar 600W Monocristalino...".
 */
export function extractDefaultQuoteProductLabel(listingTitle?: string | null): string {
  const clean = (listingTitle ?? "").trim();
  if (!clean) return "";
  const isSolarModule = /(?:placa|painel|m[óo]dulo|solar|fotovoltaic)/i.test(clean);
  const powerMatch = clean.match(/\b(\d{2,4})\s*w\b/i);
  if (isSolarModule && powerMatch) {
    return `${powerMatch[1]}W`;
  }
  return clean;
}

export function formatFreightProductPhrase(
  quantityRaw: number | string | null | undefined,
  productLabel?: string | null
): string {
  const cleanProduct = (productLabel ?? "").trim();
  const { paddedQuantity, unitLabel } = formatModuleQuantityParts(quantityRaw);

  if (!cleanProduct) {
    return `${paddedQuantity} ${unitLabel}`;
  }
  // Se o operador já digitou quantidade + unidade manualmente (ex: "04 módulos 600W"), evita duplicar
  if (/^\d{1,3}\s+(?:m[óo]dulos?|placas?|unidades?|unid\.?|kits?)\b/i.test(cleanProduct)) {
    return cleanProduct;
  }
  return `${paddedQuantity} ${unitLabel} ${cleanProduct}`;
}

export function buildFreightAnswerText(params: {
  buyerFirstName?: string | null;
  quantity?: number | string | null;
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
  const productPhrase = formatFreightProductPhrase(params.quantity, params.productLabel);
  const formattedCep = formatCep(params.cep);
  const locationPart =
    params.city && params.uf
      ? ` (${params.city.trim().toUpperCase()} - ${params.uf.trim().toUpperCase()})`
      : params.city
      ? ` (${params.city.trim().toUpperCase()})`
      : params.uf
      ? ` (${params.uf.trim().toUpperCase()})`
      : "";
  const priceStr = formatCurrencyValuePtBr(params.freightPriceRs);
  const daysRaw = String(params.deliveryBusinessDays || "").replace(/\D/g, "");
  const daysPadded = daysRaw ? daysRaw.padStart(2, "0") : "07";
  const quoteSuffix = params.quoteCode?.trim()
    ? ` Cotação ${params.quoteCode.trim().toUpperCase()}`
    : "";

  const headerLine = `${greeting}${namePart}! O valor do frete de ${productPhrase} para o CEP ${formattedCep}${locationPart} é de R$ ${priceStr}, com previsão de entrega de ${daysPadded} dias úteis após o pagamento do frete.${quoteSuffix}`;
  return `${headerLine}\n${FREIGHT_QUOTE_TEMPLATE_FOOTER}`;
}

export function interpolateQuickReplyTemplate(
  templateBody: string,
  vars: {
    buyerFirstName?: string | null;
    quantity?: number | string | null;
    productLabel?: string | null;
    cep?: string | null;
    uf?: string | null;
    city?: string | null;
    freightPriceRs?: string | number | null;
    deliveryBusinessDays?: string | number | null;
    quoteCode?: string | null;
    greeting?: string;
  }
): string {
  const greeting = vars.greeting || getGreetingByBrazilHour();
  const firstName = vars.buyerFirstName?.trim() || "";
  const { paddedQuantity, unitLabel } = formatModuleQuantityParts(vars.quantity);
  const formattedCep = vars.cep ? formatCep(vars.cep) : "[CEP]";
  const cleanQuoteCode = vars.quoteCode?.trim().toUpperCase() || "";
  const quoteSuffix = cleanQuoteCode ? ` Cotação ${cleanQuoteCode}` : "";
  const hasPrice =
    vars.freightPriceRs !== null &&
    vars.freightPriceRs !== undefined &&
    String(vars.freightPriceRs).trim() !== "" &&
    parsePtBrMoney(vars.freightPriceRs) > 0;
  const daysRaw =
    vars.deliveryBusinessDays !== null && vars.deliveryBusinessDays !== undefined
      ? String(vars.deliveryBusinessDays).replace(/\D/g, "")
      : "";

  return templateBody
    .replace(/\{saudacao\}/g, greeting)
    .replace(/\{nome\}/g, firstName)
    .replace(/ +!/g, "!")
    .replace(/\{quantidade\}/g, paddedQuantity)
    .replace(/\{modulo_ou_modulos\}/g, unitLabel)
    .replace(/\{produto\}/g, vars.productLabel?.trim() || "este produto")
    .replace(/\{cep\}/g, formattedCep)
    .replace(/\{uf\}/g, vars.uf?.trim().toUpperCase() || "UF")
    .replace(/\{cidade\}/g, vars.city?.trim().toUpperCase() || "CIDADE")
    .replace(
      /\{valor_frete\}/g,
      hasPrice ? formatCurrencyValuePtBr(vars.freightPriceRs!) : "0,00"
    )
    .replace(/\{prazo\}/g, daysRaw ? daysRaw.padStart(2, "0") : "07")
    .replace(/\{cotacao\}/g, cleanQuoteCode)
    .replace(/\{cotacao_sufixo\}/g, quoteSuffix)
    .replace(/ {2,}/g, " ");
}

export const CARRIER_PRESETS = [
  "Translovato",
  "EJL",
  "LTSL (Parceira EJL) - para BA / SE / AL",
] as const;

/**
 * Dados fixos padrão da Khronos / SegOnline para as Etapas 1 e 2 da Translovato.
 * Podem ser sobrescritos via variáveis de ambiente no servidor quando a API for ativada.
 */
export const DEFAULT_TRANSLOVATO_COMPANY = {
  senderCnpjDigits: "78323094000470",
  senderCnpjFormatted: "78.323.094/0004-70",
  legalName: "KHRONOS IND COM E SERV",
  collectCepDigits: "88075000",
  collectCepFormatted: "88075-000",
  collectStateUf: "SC",
  collectStateLabel: "SC - SANTA CATARINA",
  collectCity: "FLORIANÓPOLIS",
  // Enquanto não há CPF/CNPJ do comprador na pergunta do ML, usa-se o próprio CNPJ da empresa
  defaultRecipientDocumentDigits: "78323094000470",
  defaultRecipientDocumentFormatted: "78.323.094/0004-70",
  redispatch: false,
  defaultProductClassification: "PAINEL SOLAR / DIVERSOS",
} as const;

export type DimensionUnitInput = "mm" | "cm" | "m";

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export function convertDimensionToMeters(
  value: number | null | undefined,
  unit: DimensionUnitInput | string | null | undefined = "cm"
): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const normalizedUnit = String(unit || "cm").trim().toLowerCase();
  if (normalizedUnit === "mm") return round4(num / 1000);
  if (normalizedUnit === "m") return round4(num);
  return round4(num / 100);
}

export function formatMetersPtBr(meters: number, maxDecimals = 4): string {
  if (!Number.isFinite(meters) || meters <= 0) return "0,00";
  return meters.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  });
}

export interface TranslovatoVolumeMetricsInput {
  quantity: number | string | null | undefined;
  unitPriceRs: number | string | null | undefined;
  invoiceOverrideRs?: number | string | null;
  unitWeightGrams?: number | null;
  unitWeightKgOverride?: number | string | null;
  unitHeight?: number | null;
  unitWidth?: number | null;
  unitDepth?: number | null;
  dimensionUnit?: DimensionUnitInput | string | null;
  heightMetersOverride?: number | string | null;
  widthMetersOverride?: number | string | null;
  depthMetersOverride?: number | string | null;
  volumesPerUnit?: number;
}

export interface TranslovatoVolumeMetricsResult {
  quantity: number;
  volumesQty: number;
  unitPriceRs: number;
  calculatedInvoiceValueRs: number;
  effectiveInvoiceValueRs: number;
  isInvoiceOverridden: boolean;
  unitWeightKg: number;
  totalWeightKg: number;
  heightM: number;
  widthM: number;
  depthM: number;
  totalCubageM3: number;
}

export function parsePtBrDecimal(raw: string | number | null | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : 0;
  if (raw == null) return 0;
  const s = String(raw).trim();
  if (!s) return 0;
  const normalized = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

/**
 * Calcula todos os campos exigidos na Etapa 4 da Translovato:
 * - VALOR DA NF* = Valor Unitário × Quantidade (ou override manual para Kits)
 * - PESO TOTAL (KG)* = Peso Unitário (kg) × Quantidade
 * - QTD. VOLUMES* = Volumes por unidade × Quantidade
 * - ALTURA (M)*, LARGURA (M)*, PROFUNDIDADE (M)* convertidos para metros
 */
export function calculateTranslovatoVolumeMetrics(
  input: TranslovatoVolumeMetricsInput
): TranslovatoVolumeMetricsResult {
  const quantity = normalizeModuleQuantity(input.quantity);
  const volumesPerUnit =
    typeof input.volumesPerUnit === "number" && input.volumesPerUnit >= 1
      ? Math.floor(input.volumesPerUnit)
      : 1;
  const volumesQty = quantity * volumesPerUnit;

  const unitPriceRs = round2(parsePtBrMoney(input.unitPriceRs));
  const calculatedInvoiceValueRs = round2(unitPriceRs * quantity);

  const hasOverride =
    input.invoiceOverrideRs !== null &&
    input.invoiceOverrideRs !== undefined &&
    String(input.invoiceOverrideRs).trim() !== "";
  const overrideVal = hasOverride ? round2(parsePtBrMoney(input.invoiceOverrideRs)) : 0;
  const isInvoiceOverridden = hasOverride && overrideVal > 0;
  const effectiveInvoiceValueRs = isInvoiceOverridden
    ? overrideVal
    : calculatedInvoiceValueRs;

  const hasWeightOverride =
    input.unitWeightKgOverride !== null &&
    input.unitWeightKgOverride !== undefined &&
    String(input.unitWeightKgOverride).trim() !== "";
  const unitWeightKg = hasWeightOverride
    ? round4(parsePtBrDecimal(input.unitWeightKgOverride))
    : input.unitWeightGrams != null && Number(input.unitWeightGrams) > 0
    ? round4(Number(input.unitWeightGrams) / 1000)
    : 0;

  const totalWeightKg = round2(unitWeightKg * quantity);

  const unit = input.dimensionUnit || "cm";
  const heightM =
    input.heightMetersOverride != null && String(input.heightMetersOverride).trim() !== ""
      ? round4(parsePtBrDecimal(input.heightMetersOverride))
      : convertDimensionToMeters(input.unitHeight, unit);
  const widthM =
    input.widthMetersOverride != null && String(input.widthMetersOverride).trim() !== ""
      ? round4(parsePtBrDecimal(input.widthMetersOverride))
      : convertDimensionToMeters(input.unitWidth, unit);
  const depthM =
    input.depthMetersOverride != null && String(input.depthMetersOverride).trim() !== ""
      ? round4(parsePtBrDecimal(input.depthMetersOverride))
      : convertDimensionToMeters(input.unitDepth, unit);

  const totalCubageM3 = round4(heightM * widthM * depthM * volumesQty);

  return {
    quantity,
    volumesQty,
    unitPriceRs,
    calculatedInvoiceValueRs,
    effectiveInvoiceValueRs,
    isInvoiceOverridden,
    unitWeightKg,
    totalWeightKg,
    heightM,
    widthM,
    depthM,
    totalCubageM3,
  };
}

export interface TranslovatoQuoteApiPayload {
  /** Etapa 1: Identificação do Remetente */
  sender: {
    cnpj: string;
    legalName: string;
    collectCep: string;
    collectStateUf: string;
    collectCity: string;
  };
  /** Etapa 2: Identificação do Destinatário */
  recipient: {
    redispatch: boolean;
    redispatchCnpj: string | null;
    document: string;
    deliveryCep: string;
    deliveryStateUf: string | null;
    deliveryCity: string | null;
  };
  /** Etapa 4: Identificação do Volume (cubagem/peso cubado calculados na API da transportadora) */
  cargo: {
    productClassification: string;
    erpProductCode: string | null;
    erpProductSku: string | null;
    invoiceValueRs: number;
    totalWeightKg: number;
    volumes: Array<{
      quantity: number;
      heightM: number;
      widthM: number;
      depthM: number;
    }>;
  };
}

export function buildTranslovatoQuotePayload(params: {
  destinationCep: string;
  destinationUf?: string | null;
  destinationCity?: string | null;
  invoiceValueRs: number;
  totalWeightKg: number;
  volumesQty: number;
  heightM: number;
  widthM: number;
  depthM: number;
  productClassification?: string | null;
  erpProductCode?: string | null;
  erpProductSku?: string | null;
  senderCnpj?: string | null;
  senderLegalName?: string | null;
  collectCep?: string | null;
  collectStateUf?: string | null;
  collectCity?: string | null;
  recipientDocument?: string | null;
}): TranslovatoQuoteApiPayload {
  const senderCnpj =
    (params.senderCnpj ?? DEFAULT_TRANSLOVATO_COMPANY.senderCnpjDigits).replace(/\D/g, "") ||
    DEFAULT_TRANSLOVATO_COMPANY.senderCnpjDigits;
  const recipientDoc =
    (
      params.recipientDocument ?? DEFAULT_TRANSLOVATO_COMPANY.defaultRecipientDocumentDigits
    ).replace(/\D/g, "") || senderCnpj;

  return {
    sender: {
      cnpj: senderCnpj,
      legalName: params.senderLegalName?.trim() || DEFAULT_TRANSLOVATO_COMPANY.legalName,
      collectCep:
        (params.collectCep ?? DEFAULT_TRANSLOVATO_COMPANY.collectCepDigits).replace(
          /\D/g,
          ""
        ) || DEFAULT_TRANSLOVATO_COMPANY.collectCepDigits,
      collectStateUf:
        params.collectStateUf?.trim().toUpperCase() ||
        DEFAULT_TRANSLOVATO_COMPANY.collectStateUf,
      collectCity:
        params.collectCity?.trim().toUpperCase() || DEFAULT_TRANSLOVATO_COMPANY.collectCity,
    },
    recipient: {
      redispatch: false,
      redispatchCnpj: null,
      document: recipientDoc,
      deliveryCep: params.destinationCep.replace(/\D/g, "").slice(0, 8),
      deliveryStateUf: params.destinationUf?.trim().toUpperCase() || null,
      deliveryCity: params.destinationCity?.trim().toUpperCase() || null,
    },
    cargo: {
      productClassification:
        params.productClassification?.trim() ||
        DEFAULT_TRANSLOVATO_COMPANY.defaultProductClassification,
      erpProductCode: params.erpProductCode?.trim() || null,
      erpProductSku: params.erpProductSku?.trim() || null,
      invoiceValueRs: round2(Math.max(0, params.invoiceValueRs)),
      totalWeightKg: round2(Math.max(0, params.totalWeightKg)),
      volumes: [
        {
          quantity: Math.max(1, Math.floor(params.volumesQty || 1)),
          heightM: round4(Math.max(0, params.heightM)),
          widthM: round4(Math.max(0, params.widthM)),
          depthM: round4(Math.max(0, params.depthM)),
        },
      ],
    },
  };
}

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
  informedDeliveryBusinessDays?: number | null;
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
    "Prazo Transp. - Dias Uteis",
    "Numero Cotacao (cot. 1)",
    "Valor da nota - Anuncio + FRETE (R$)",
    "FRETE NF cheia (cot. 2) (R$)",
    "Numero Cotacao (cot. 2)",
    "VALOR (R$) FRETE (cot. 2 + 5%)",
    "Frete informado ao Cliente (R$)",
    "Prazo informado ao Cliente - Dias Uteis",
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
        r.informedDeliveryBusinessDays != null
          ? String(r.informedDeliveryBusinessDays)
          : r.deliveryBusinessDays != null
          ? String(r.deliveryBusinessDays)
          : "",
      ]
        .map(escapeCsvCell)
        .join(";")
    );
  }
  // BOM UTF-8 para o Excel no Windows abrir acentos e R$ corretamente
  return `\uFEFF${lines.join("\r\n")}`;
}
