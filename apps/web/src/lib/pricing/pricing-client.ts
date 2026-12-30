import { Decimal, type PsychologicalRoundingMode } from "./decimal";
import type { PricingOrgSettings } from "./feature-flag";
import type { MlReadOnlyQuoteResult } from "./ml-readonly-quote";
import type {
  FormulaPreviewCaseComparison,
  ListPricingListingsQuery,
  PricingListingRowDto,
  SemaphoreColor,
} from "./pricing-repository";
import type {
  ForwardCalculationResult,
  MarketplaceFeeTier,
  PricingFamily,
  PricingFormulaDefinition,
  PricingProfileDefinition,
  PricingProfileParameters,
  ReverseCalculationResult,
  ValueOrigin,
} from "./types";

export const PRICING_FLAG_CHANGED_EVENT = "erp:pricing-flag-changed";

export function shouldDisplayPricingInSidebar(
  status: { schemaReady?: boolean; enabled?: boolean } | null | undefined
): boolean {
  return Boolean(status && status.schemaReady === true && status.enabled === true);
}

export interface PricingPermissionsDto {
  canRead: boolean;
  canSimulate: boolean;
  canSaveSimulation: boolean;
  canDraft: boolean;
  canPublish: boolean;
  canToggleFlag: boolean;
}

export interface PricingFeatureStatusDto {
  success: boolean;
  schemaReady: boolean;
  enabled: boolean;
  forcedDisabledByEnv: boolean;
  permissions: PricingPermissionsDto;
  settings: PricingOrgSettings;
}

export interface PricingProfileRecordDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  family: PricingFamily;
  isSystemDefault: boolean;
  isActive: boolean;
  validFrom: string | null;
  validTo: string | null;
  currentPublishedVersionId: string | null;
  publishedProfileVersionRowId: string | null;
  publishedFormulaVersionRowId: string | null;
  publishedDefinition: PricingProfileDefinition | null;
  latestDraftDefinition:
    | (PricingProfileDefinition & {
        versionRowId: string;
        formulaVersionRowId: string;
      })
    | null;
  versions: Array<{
    id: string;
    versionNumber: number;
    status: "draft" | "published" | "archived";
    formulaVersionId: string;
    changeNotes: string | null;
    publishedAt: string | null;
    createdAt: string;
  }>;
}

export interface PricingFormulaRecordDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  familyHint: PricingFamily;
  isSystemDefault: boolean;
  isActive: boolean;
  currentPublishedVersionId: string | null;
  publishedDefinition: PricingFormulaDefinition | null;
  latestDraftDefinition:
    | (PricingFormulaDefinition & {
        versionRowId: string;
      })
    | null;
  versions: Array<{
    id: string;
    versionNumber: number;
    status: "draft" | "published" | "archived";
    changeNotes: string | null;
    publishedAt: string | null;
    createdAt: string;
  }>;
}

export interface PricingMarketplaceFeeRuleRowDto {
  id: string;
  organization_id: string;
  platform: "mercadolivre" | "shopee";
  seller_id: string;
  name: string;
  tiers: MarketplaceFeeTier[];
  is_active: boolean;
  updated_at: string | null;
}

export interface PricingVisualListingGroup {
  groupKey: string;
  groupTitle: string;
  sku: string | null;
  internalProductSku: string | null;
  internalProductName: string | null;
  items: PricingListingRowDto[];
}

export const ORIGIN_LABELS_PT_BR: Record<string, string> = {
  api_ml: "API Mercado Livre",
  ml_derived_estimate: "Estimativa derivada ML",
  ml_live_quote_readonly: "Cotação oficial ML (GET)",
  shopee_store_rule: "Regra editável da loja Shopee",
  shopee_orders_avg_reference: "Média histórica pedidos Shopee",
  manual: "Manual",
  simulation_override: "Só nesta simulação",
  protheus: "Protheus",
  erp_product_computed: "Cadastro Produto ERP",
  erp_kit_weighted: "Kit / Composição BOM ERP",
  profile_default: "Tabela padrão do perfil",
};

export const ROUNDING_MODE_LABELS_PT_BR: Record<PsychologicalRoundingMode, string> = {
  none: "Sem arredondamento psicológico (centavo exato)",
  cents_90_up: "Terminar em ,90 para cima (garante margem mínima)",
  cents_90_nearest: "Terminar em ,90 mais próximo",
  cents_99_up: "Terminar em ,99 para cima (garante margem mínima)",
  cents_99_nearest: "Terminar em ,99 mais próximo",
};

export const SEMAPHORE_META_PT_BR: Record<
  SemaphoreColor,
  { label: string; badgeClass: string; dotClass: string }
> = {
  green: {
    label: "Saudável",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  yellow: {
    label: "Atenção",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    dotClass: "bg-amber-500",
  },
  red: {
    label: "Baixa",
    badgeClass: "bg-orange-50 text-orange-800 border-orange-200",
    dotClass: "bg-orange-500",
  },
  loss: {
    label: "Prejuízo",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
    dotClass: "bg-rose-600",
  },
  pending: {
    label: "Pendente",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-300",
    dotClass: "bg-slate-400",
  },
};

/**
 * Formata string decimal canônica (`"1545.00"`) no padrão brasileiro (`"R$ 1.545,00"`)
 * puramente por manipulação textual (sem converter para float binário IEEE-754).
 */
export function formatCurrencyPtBr(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const trimmed = String(value).trim();
  const isNeg = trimmed.startsWith("-");
  const unsigned = isNeg ? trimmed.slice(1) : trimmed;
  const [rawInt = "0", rawFrac = "00"] = unsigned.split(".");
  const cleanInt = rawInt.replace(/^0+(?=\d)/, "") || "0";
  const groupedInt = cleanInt.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const frac2 = (rawFrac + "00").slice(0, 2);
  return `${isNeg ? "- " : ""}R$ ${groupedInt},${frac2}`;
}

/**
 * Formata string de pontos percentuais (`"45.06"`) no padrão brasileiro (`"45,06%"`)
 * puramente por manipulação textual.
 */
export function formatPctPtBr(
  value: string | null | undefined,
  decimals: 2 | 4 = 2
): string {
  if (value === null || value === undefined || value === "") return "—";
  const trimmed = String(value).trim();
  const isNeg = trimmed.startsWith("-");
  const unsigned = isNeg ? trimmed.slice(1) : trimmed;
  const [rawInt = "0", rawFrac = ""] = unsigned.split(".");
  const cleanInt = rawInt.replace(/^0+(?=\d)/, "") || "0";
  const groupedInt = cleanInt.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const paddedFrac = (rawFrac + "0000").slice(0, decimals);
  return `${isNeg ? "-" : ""}${groupedInt},${paddedFrac}%`;
}

/**
 * Converte razão decimal (`"0.0925"`) para exibição em pontos percentuais (`"9.25"`) sem float.
 */
export function ratioStringToPctInput(ratioStr: string | null | undefined): string {
  if (!ratioStr) return "0";
  const s = String(ratioStr).trim();
  const neg = s.startsWith("-");
  const u = neg ? s.slice(1) : s;
  const [i = "0", f = ""] = u.split(".");
  const fPad = (f + "000000").slice(0, 6);
  const shiftedInt = (i + fPad.slice(0, 2)).replace(/^0+(?=\d)/, "") || "0";
  const shiftedFrac = fPad.slice(2).replace(/0+$/, "");
  return `${neg ? "-" : ""}${shiftedInt}${shiftedFrac ? "." + shiftedFrac : ""}`;
}

/**
 * Converte pontos percentuais digitados pelo usuário (`"9,25"` ou `"9.25"`) para razão (`"0.0925"`).
 */
export function pctInputToRatioString(pctStr: string): string {
  const norm = String(pctStr || "0")
    .trim()
    .replace(",", ".");
  if (!norm || norm === ".") return "0";
  const neg = norm.startsWith("-");
  const u = neg ? norm.slice(1) : norm;
  const [i = "0", f = ""] = u.split(".");
  const cleanI = i.replace(/\D/g, "") || "0";
  const cleanF = f.replace(/\D/g, "");
  const paddedI = cleanI.padStart(3, "0");
  const nextInt = paddedI.slice(0, paddedI.length - 2).replace(/^0+(?=\d)/, "") || "0";
  const nextFrac = (paddedI.slice(paddedI.length - 2) + cleanF).replace(/0+$/, "");
  return `${neg ? "-" : ""}${nextInt}.${nextFrac || "0"}`;
}

export function formatOriginLabelPtBr(origin: ValueOrigin | string | null | undefined): string {
  if (!origin) return "Não informado";
  return ORIGIN_LABELS_PT_BR[origin] ?? origin;
}

/**
 * Calcula o valor da comissão em R$ (`Preço × Comissão% / 100`) em ponto fixo exato (`Decimal`),
 * sem qualquer float IEEE-754.
 */
export function computeCommissionAmountFromPct(
  priceStr: string | null | undefined,
  pctStr: string | null | undefined
): string {
  try {
    const cleanP = String(priceStr ?? "").trim().replace(",", ".");
    const cleanPct = String(pctStr ?? "").trim().replace(",", ".");
    if (!cleanP || !cleanPct) return "0.00";
    const price = Decimal.from(cleanP);
    const pct = Decimal.from(cleanPct);
    if (price.lte(Decimal.ZERO) || pct.lte(Decimal.ZERO)) return "0.00";
    return price.mul(Decimal.fromPctPoints(pct)).round(2).toFixed(2);
  } catch {
    return "0.00";
  }
}

/**
 * Calcula a alíquota de comissão em pontos percentuais (`Comissão R$ / Preço × 100`) em ponto fixo exato (`Decimal`).
 */
export function computeCommissionPctFromAmount(
  priceStr: string | null | undefined,
  amountStr: string | null | undefined
): string {
  try {
    const cleanP = String(priceStr ?? "").trim().replace(",", ".");
    const cleanAmt = String(amountStr ?? "").trim().replace(",", ".");
    if (!cleanP || !cleanAmt) return "0.00";
    const price = Decimal.from(cleanP);
    const amt = Decimal.from(cleanAmt);
    if (price.lte(Decimal.ZERO) || amt.lte(Decimal.ZERO)) return "0.00";
    return amt.div(price).toPctPoints().round(2).toFixed(2);
  } catch {
    return "0.00";
  }
}

export function formatDateTimePtBr(iso: string | null | undefined): string {
  if (!iso) return "Sem data";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Sem data";
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function isSyncStale(
  iso: string | null | undefined,
  thresholdHours: number
): boolean {
  if (!iso) return true;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return true;
  return Date.now() - ts > thresholdHours * 3600 * 1000;
}

/**
 * Agrupa visualmente opções precificáveis por família/SKU (`visualGroupKey` ou `internalProductId`),
 * mantendo cada opção (Clássico, Premium, variação Shopee) separada dentro do grupo (Decisão #2).
 */
export function groupPricingListingsForDisplay(
  items: PricingListingRowDto[]
): PricingVisualListingGroup[] {
  const groups = new Map<string, PricingVisualListingGroup>();

  for (const item of items) {
    const key = item.internalProductId
      ? `erp:${item.internalProductId}`
      : item.sku
      ? `sku:${item.sku.trim().toUpperCase()}`
      : item.visualGroupKey || item.canonicalListingKey;

    let grp = groups.get(key);
    if (!grp) {
      grp = {
        groupKey: key,
        groupTitle:
          item.internalProductName ||
          (item.sku ? `SKU ${item.sku}` : item.title),
        sku: item.sku,
        internalProductSku: item.internalProductSku,
        internalProductName: item.internalProductName,
        items: [],
      };
      groups.set(key, grp);
    }
    grp.items.push(item);
  }

  return Array.from(groups.values());
}

export function buildDeParaCsvTemplate(): string {
  return [
    "sku_interno;codigo_protheus;sku_ml;sku_shopee;seller_id",
    "SKU-EXEMPLO-01;PRT-000123;MLB-SKU-01;SHP-SKU-01;",
  ].join("\n");
}

// ============================================================================
// CLIENTE HTTP CENTRALIZADO PARA `/api/pricing/*`
// ============================================================================

async function parseApiJson<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.success === false) {
    const message =
      json?.error || `Erro na comunicação com o servidor (HTTP ${res.status}).`;
    throw new Error(message);
  }
  return json as T;
}

export async function apiGetPricingFeatureStatus(): Promise<PricingFeatureStatusDto> {
  const res = await fetch("/api/pricing/feature-status", { cache: "no-store" });
  return parseApiJson<PricingFeatureStatusDto>(res);
}

export async function apiUpdatePricingFeatureStatus(payload: {
  module_enabled?: boolean;
  semaphore_red_max_pct?: string;
  semaphore_yellow_max_pct?: string;
  stale_sync_threshold_hours?: number;
  default_rounding_mode?: PsychologicalRoundingMode;
}): Promise<PricingFeatureStatusDto & { message: string }> {
  const res = await fetch("/api/pricing/feature-status", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiListPricingListings(query: ListPricingListingsQuery): Promise<{
  items: PricingListingRowDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
  summary: {
    total: number;
    green: number;
    yellow: number;
    red: number;
    loss: number;
    pending: number;
    variationPendingCount: number;
    belowTargetCount?: number;
    aboveTargetCount?: number;
  };
  accounts: Array<{
    id: string;
    platform: "mercadolivre" | "shopee";
    seller_id: string;
    account_name: string;
    store_key: string;
  }>;
}> {
  const sp = new URLSearchParams();
  if (query.page) sp.set("page", String(query.page));
  if (query.pageSize) sp.set("pageSize", String(query.pageSize));
  if (query.store) sp.set("store", query.store);
  if (query.platform) sp.set("platform", query.platform);
  if (query.q) sp.set("q", query.q);
  if (query.sku) sp.set("sku", query.sku);
  if (query.semaphore) sp.set("semaphore", query.semaphore);
  if (query.marginAlert && query.marginAlert !== "all") {
    sp.set("marginAlert", query.marginAlert);
  }
  if (query.onlyPending) sp.set("onlyPending", "true");
  if (query.profileId) sp.set("profileId", query.profileId);

  const res = await fetch(`/api/pricing/listings?${sp.toString()}`, {
    cache: "no-store",
  });
  return parseApiJson(res);
}

export async function apiRunPricingSimulation(payload: Record<string, unknown>): Promise<{
  mode: "price_to_margin" | "margin_to_price";
  result: ForwardCalculationResult | ReverseCalculationResult;
  savedSimulationId: string | null;
}> {
  const res = await fetch("/api/pricing/listings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiSaveListingTargetMargin(payload: {
  canonicalListingKey: string;
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  externalItemId: string;
  externalVariationId?: string;
  targetMarginPctPoints: string | null;
  targetMarginHighDeltaPct?: string;
}): Promise<{
  targetMarginPctPoints: string | null;
  targetMarginHighDeltaPct: string;
  message: string;
}> {
  const res = await fetch("/api/pricing/listings/target-margin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiGetSavedSimulations(
  canonicalListingKey?: string
): Promise<{ simulations: Array<Record<string, any>> }> {
  const sp = new URLSearchParams({ limit: "30" });
  if (canonicalListingKey) sp.set("canonicalListingKey", canonicalListingKey);
  const res = await fetch(`/api/pricing/simulations?${sp.toString()}`, {
    cache: "no-store",
  });
  return parseApiJson(res);
}

export async function apiGetMlReadOnlyQuote(params: {
  canonicalListingKey: string;
  sellerId: string;
  externalItemId: string;
  simulatedPriceRs: string;
  listingType: "classic" | "premium";
  freeShipping?: boolean;
}): Promise<{ quote: MlReadOnlyQuoteResult }> {
  const sp = new URLSearchParams({
    canonicalListingKey: params.canonicalListingKey,
    sellerId: params.sellerId,
    externalItemId: params.externalItemId,
    simulatedPriceRs: params.simulatedPriceRs,
    listingType: params.listingType,
    freeShipping: params.freeShipping ? "true" : "false",
  });
  const res = await fetch(`/api/pricing/ml-quote?${sp.toString()}`, {
    cache: "no-store",
  });
  return parseApiJson(res);
}

export async function apiSaveSkuCost(payload: Record<string, unknown>): Promise<{
  message: string;
  record: Record<string, any>;
}> {
  const res = await fetch("/api/pricing/sku-costs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export interface PricingCatalogProductOptionDto {
  id: string;
  code: string;
  sku: string;
  protheusCode: string | null;
  name: string;
  category: string | null;
  productType: "simple" | "ppf_piece" | "kit";
  unitCostRs: string;
  ipiPctPoints: string;
  defaultProfileId: string | null;
  defaultProfileName: string | null;
  costVerifiedAt: string | null;
  kitComponents: Array<{ productId: string; quantity: number }>;
}

export async function apiGetListingProductsCatalog(params: {
  platform: "mercadolivre" | "shopee";
  externalItemId: string;
}): Promise<{
  catalog: PricingCatalogProductOptionDto[];
  currentSelection: {
    isKit: boolean;
    linkedProductId: string | null;
    kitName: string | null;
    items: Array<{ productId: string; quantity: number }>;
  };
}> {
  const sp = new URLSearchParams({
    platform: params.platform,
    externalItemId: params.externalItemId,
  });
  const res = await fetch(`/api/pricing/listing-products?${sp.toString()}`, {
    cache: "no-store",
  });
  return parseApiJson(res);
}

export async function apiSaveListingProducts(payload: {
  canonicalListingKey: string;
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  externalItemId: string;
  listingSku?: string | null;
  listingTitle?: string | null;
  listingThumbnail?: string | null;
  kitName?: string | null;
  profileId?: string | null;
  items: Array<{ productId: string; quantity: number }>;
}): Promise<{
  message: string;
  internalProductId: string | null;
  isKit: boolean;
  resolvedCostRs: string | null;
  resolvedIpiPctPoints: string | null;
  resolvedProfileId: string | null;
}> {
  const res = await fetch("/api/pricing/listing-products", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiListProfiles(): Promise<{
  profiles: PricingProfileRecordDto[];
}> {
  const res = await fetch("/api/pricing/profiles", { cache: "no-store" });
  return parseApiJson(res);
}

export async function apiCreateProfile(payload: {
  duplicateFromProfileId?: string;
  slug?: string;
  name: string;
  description?: string | null;
  family: PricingFamily;
  costType: PricingProfileDefinition["costType"];
  ipiType: PricingProfileDefinition["ipiType"];
  formulaVersionId?: string | null;
  parameters: PricingProfileParameters;
  validFrom?: string | null;
  validTo?: string | null;
  changeNotes?: string | null;
  publishImmediately?: boolean;
  previewConfirmed?: boolean;
}): Promise<Record<string, any>> {
  const res = await fetch("/api/pricing/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiSaveProfileDraft(
  profileId: string,
  payload: Record<string, unknown>
): Promise<Record<string, any>> {
  const res = await fetch(`/api/pricing/profiles/${encodeURIComponent(profileId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiManageProfile(
  profileId: string,
  payload: {
    action: "publish_draft" | "activate" | "deactivate" | "rollback_to_version";
    targetVersionId?: string;
    previewConfirmed?: boolean;
  }
): Promise<Record<string, any>> {
  const res = await fetch(`/api/pricing/profiles/${encodeURIComponent(profileId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiListFormulas(): Promise<{
  formulas: PricingFormulaRecordDto[];
}> {
  const res = await fetch("/api/pricing/formulas", { cache: "no-store" });
  return parseApiJson(res);
}

export async function apiPreviewFormula(payload: {
  previousFormulaVersionId?: string | null;
  steps: PricingFormulaDefinition["steps"];
  outputs: PricingFormulaDefinition["outputs"];
  reversePriceExpression?: string | null;
  customCases?: Array<{
    name: string;
    profileSlug?: string;
    costRs: string;
    ipiPctPoints: string;
    priceRs: string;
    commissionPctPoints: string;
    fixedFeeRs?: string;
    shippingRs?: string;
  }>;
}): Promise<{
  valid: boolean;
  validation: {
    valid: boolean;
    issues: Array<{ code: string; severity: "error" | "warning"; message: string; stepId?: string }>;
  };
  comparisons: FormulaPreviewCaseComparison[];
}> {
  const res = await fetch("/api/pricing/formulas/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiCreateFormula(
  payload: Record<string, unknown>
): Promise<Record<string, any>> {
  const res = await fetch("/api/pricing/formulas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiSaveFormulaDraft(
  formulaId: string,
  payload: Record<string, unknown>
): Promise<Record<string, any>> {
  const res = await fetch(`/api/pricing/formulas/${encodeURIComponent(formulaId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiManageFormula(
  formulaId: string,
  payload: {
    action: "publish_draft" | "activate" | "deactivate";
    draftVersionId?: string;
    previewConfirmed?: boolean;
  }
): Promise<Record<string, any>> {
  const res = await fetch(`/api/pricing/formulas/${encodeURIComponent(formulaId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiListFeeRules(): Promise<{
  rules: PricingMarketplaceFeeRuleRowDto[];
}> {
  const res = await fetch("/api/pricing/fee-rules", { cache: "no-store" });
  return parseApiJson(res);
}

export async function apiSaveFeeRule(payload: {
  platform: "mercadolivre" | "shopee";
  sellerId: string;
  name: string;
  tiers: MarketplaceFeeTier[];
}): Promise<{ message: string; rule: PricingMarketplaceFeeRuleRowDto }> {
  const res = await fetch("/api/pricing/fee-rules", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiGetCodeLinksWorkspace(): Promise<{
  links: Array<Record<string, any>>;
  pendingListings: Array<{
    canonicalListingKey: string;
    platform: "mercadolivre" | "shopee";
    sellerId: string;
    storeName: string;
    externalItemId: string;
    sku: string | null;
    title: string;
  }>;
  unlinkedProducts: Array<{
    id: string;
    code: string;
    sku: string;
    ean: string | null;
    name: string;
  }>;
  suggestions: Array<{
    internalProductId: string;
    internalProductSku: string;
    internalProductName: string;
    externalSystem: "protheus" | "mercadolivre_sku" | "shopee_sku";
    sellerId: string;
    externalCode: string;
    canonicalListingKey: string | null;
    linkStatus: "suggested";
    matchReason: string;
    confidenceScore: number;
  }>;
}> {
  const res = await fetch("/api/pricing/code-links", { cache: "no-store" });
  return parseApiJson(res);
}

export async function apiConfirmOrRejectCodeLink(payload: {
  action: "confirm" | "reject";
  internalProductId: string;
  externalSystem: "protheus" | "mercadolivre_sku" | "shopee_sku";
  sellerId?: string;
  externalCode: string;
  canonicalListingKey?: string | null;
  matchReason?: string;
  notes?: string | null;
}): Promise<{ message: string; link: Record<string, any> }> {
  const res = await fetch("/api/pricing/code-links", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function apiImportCodeLinksSpreadsheet(params: {
  file: File;
  mode: "preview" | "commit";
}): Promise<{
  mode: "preview" | "commit";
  committedCount: number;
  preview: {
    fileName: string;
    totalSpreadsheetRows: number;
    readyCount: number;
    alreadyLinkedCount: number;
    conflictCount: number;
    invalidCount: number;
    items: Array<{
      rowNumber: number;
      internalSkuInput: string;
      internalProductId: string;
      internalProductName: string;
      externalSystem: "protheus" | "mercadolivre_sku" | "shopee_sku";
      sellerId: string;
      externalCode: string;
      status: "ready" | "already_linked" | "conflict" | "invalid";
      message: string;
    }>;
  };
}> {
  const form = new FormData();
  form.append("file", params.file);
  form.append("mode", params.mode);
  const res = await fetch("/api/pricing/code-links/import", {
    method: "POST",
    body: form,
  });
  return parseApiJson(res);
}
