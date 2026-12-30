import type {
  CepAddressInfo,
  DimensionUnitInput,
  FreightIntentDetection,
  TranslovatoQuoteApiPayload,
} from "./cep-and-freight";

export interface MlQuestionItemContextDto {
  itemId: string;
  title: string;
  sku: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
  activePriceRs: number | null;
  basePriceRs: number | null;
  promoPriceRs: number | null;
  shippingModeLabel: string | null;
  freeShipping: boolean;
  erpProductId: string | null;
  erpProductCode?: string | null;
  erpProductSku?: string | null;
  erpProductName: string | null;
  erpWeightGrams: number | null;
  erpWidth?: number | null;
  erpHeight?: number | null;
  erpDepth?: number | null;
  erpDimensionUnit?: DimensionUnitInput | null;
  erpDimensionsLabel: string | null;
}

export interface ErpFreightProductOptionDto {
  id: string;
  code: string;
  sku: string;
  name: string;
  brand: string | null;
  productType: string;
  width: number | null;
  height: number | null;
  depth: number | null;
  dimensionUnit: DimensionUnitInput;
  weightGrams: number;
  suggestedPrice: number;
}

export interface MlQuestionDto {
  id: number;
  sellerId: string;
  storeName: string;
  itemId: string;
  status: "UNANSWERED" | "ANSWERED" | "CLOSED_UNANSWERED" | "UNDER_REVIEW" | string;
  text: string;
  dateCreated: string;
  buyerId: number | null;
  buyerName: string | null;
  buyerNickname?: string | null;
  buyerFirstName: string | null;
  answerText: string | null;
  answerDateCreated: string | null;
  isOverdue: boolean;
  freightIntent: FreightIntentDetection;
  item: MlQuestionItemContextDto;
}

export interface MlQuestionsResponseDto {
  success: boolean;
  accounts: Array<{
    id: string;
    sellerId: string;
    accountName: string;
    status: string;
  }>;
  summary: {
    totalUnanswered: number;
    totalFreightQuestions: number;
    totalOverdue: number;
    totalLoaded: number;
    hiddenOldCount?: number;
    hiddenDeletedCount?: number;
  };
  questions: MlQuestionDto[];
  errors: Array<{ sellerId: string; accountName: string; message: string }>;
}

export interface ShopeeConversationDto {
  conversationId: string;
  shopId: string;
  storeName: string;
  buyerName: string;
  lastMessageText: string;
  lastMessageAt: string | null;
  unreadCount: number;
  freightIntent: FreightIntentDetection;
}

export interface ShopeeQuestionsResponseDto {
  success: boolean;
  chatApiAvailable: boolean;
  statusMessage: string;
  accounts: Array<{
    id: string;
    sellerId: string;
    accountName: string;
    status: string;
  }>;
  conversations: ShopeeConversationDto[];
}

async function parseJson<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.success === false) {
    throw new Error(json?.error || `Erro HTTP ${res.status} ao comunicar com o servidor.`);
  }
  return json as T;
}

export async function apiFetchMlQuestions(params: {
  status?: "UNANSWERED" | "ANSWERED" | "ALL";
  sellerId?: string;
  limit?: number;
  includeOld?: boolean;
}): Promise<MlQuestionsResponseDto> {
  const sp = new URLSearchParams();
  if (params.status) sp.set("status", params.status);
  if (params.sellerId && params.sellerId !== "all") sp.set("sellerId", params.sellerId);
  if (params.limit) sp.set("limit", String(params.limit));
  if (params.includeOld) sp.set("includeOld", "true");
  const res = await fetch(`/api/perguntas/ml?${sp.toString()}`, { cache: "no-store" });
  return parseJson<MlQuestionsResponseDto>(res);
}

export async function apiSendMlAnswer(payload: {
  sellerId: string;
  questionId: number;
  text: string;
}): Promise<{ success: true; message: string; questionId: number }> {
  const res = await fetch("/api/perguntas/ml/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function apiFetchShopeeQuestions(): Promise<ShopeeQuestionsResponseDto> {
  const res = await fetch("/api/perguntas/shopee", { cache: "no-store" });
  return parseJson<ShopeeQuestionsResponseDto>(res);
}

export async function apiLookupCep(cep: string): Promise<{
  success: true;
  address: CepAddressInfo;
}> {
  const clean = cep.replace(/\D/g, "").slice(0, 8);
  const res = await fetch(`/api/perguntas/cep?cep=${encodeURIComponent(clean)}`, {
    cache: "no-store",
  });
  return parseJson(res);
}

export interface FreightQuoteLogDto {
  id: string;
  quoteDate: string;
  channel: "mercadolivre" | "shopee" | "manual" | string;
  carrierName: string;
  customerName: string | null;
  kitLabel: string;
  cep: string;
  city: string | null;
  stateUf: string | null;
  listingItemId: string | null;
  questionId: number | null;
  productInvoiceValue: number;
  freightQuote1Amount: number;
  deliveryBusinessDays: number | null;
  quote1Code: string | null;
  fullInvoiceValue: number;
  freightQuote2Amount: number;
  quote2Code: string | null;
  marginPct: number;
  freightWithMarginAmount: number;
  freightInformedAmount: number;
  informedDeliveryBusinessDays: number | null;
  notes: string | null;
  createdAt: string;
}

export interface CreateFreightQuotePayload {
  quoteDate?: string;
  channel?: "mercadolivre" | "shopee" | "manual";
  carrierName: string;
  customerName?: string | null;
  kitLabel: string;
  cep: string;
  city?: string | null;
  stateUf?: string | null;
  listingItemId?: string | null;
  questionId?: number | null;
  productInvoiceValue: number;
  freightQuote1Amount: number;
  deliveryBusinessDays?: number | null;
  quote1Code?: string | null;
  freightQuote2Amount: number;
  quote2Code?: string | null;
  marginPct?: number;
  freightInformedAmount?: number;
  informedDeliveryBusinessDays?: number | null;
  notes?: string | null;
}

export async function apiFetchFreightQuotes(params?: {
  search?: string;
  carrier?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<{
  success: true;
  migrationPending?: boolean;
  quotes: FreightQuoteLogDto[];
}> {
  const sp = new URLSearchParams();
  if (params?.search) sp.set("search", params.search);
  if (params?.carrier && params.carrier !== "all") sp.set("carrier", params.carrier);
  if (params?.dateFrom) sp.set("dateFrom", params.dateFrom);
  if (params?.dateTo) sp.set("dateTo", params.dateTo);
  const res = await fetch(`/api/perguntas/quotes?${sp.toString()}`, { cache: "no-store" });
  return parseJson(res);
}

export async function apiSaveFreightQuote(
  payload: CreateFreightQuotePayload
): Promise<{
  success: true;
  deduplicated?: boolean;
  quote: FreightQuoteLogDto;
  message: string;
}> {
  const res = await fetch("/api/perguntas/quotes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}

export async function apiDeleteFreightQuote(
  id: string
): Promise<{ success: true; message: string }> {
  const res = await fetch(`/api/perguntas/quotes?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  return parseJson(res);
}

export async function apiFetchErpFreightProducts(): Promise<{
  success: true;
  products: ErpFreightProductOptionDto[];
}> {
  const res = await fetch("/api/perguntas/erp-products", { cache: "no-store" });
  return parseJson(res);
}

export interface TranslovatoAutoQuoteRequestDto {
  senderCnpj?: string | null;
  recipientDocument?: string | null;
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
}

export interface TranslovatoAutoQuoteResponseDto {
  success: true;
  configured: boolean;
  message: string;
  quote1?: {
    priceRs: number;
    deliveryBusinessDays: number;
    quoteCode: string | null;
    cubageM3?: number | null;
    cubedWeightKg?: number | null;
  };
  quote2?: {
    fullInvoiceValueRs: number;
    priceRs: number;
    quoteCode: string | null;
  };
  suggestedInformedAmountRs?: number;
  previewPayloadQuote1: TranslovatoQuoteApiPayload;
}

export async function apiQuoteTranslovato(
  payload: TranslovatoAutoQuoteRequestDto
): Promise<TranslovatoAutoQuoteResponseDto> {
  const res = await fetch("/api/perguntas/carriers/translovato", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJson(res);
}
