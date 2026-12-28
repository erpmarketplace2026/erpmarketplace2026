import type {
  Decimal,
  DecimalInput,
  PsychologicalRoundingMode,
} from "./decimal";

export type PricingPlatform = "mercadolivre" | "shopee";

export type PricingFamily = "ttd_478" | "cs" | "custom";

export type CostInputType = "compra_antes_dos_creditos" | "com_credito" | "liquido";

export type IpiInputType = "entrada" | "saida";

export type PresumedCreditType =
  | "percentual_do_icms_venda"
  | "pontos_percentuais_sobre_venda_sem_ipi"
  | "none";

/**
 * Unidade semântica de uma variável ou resultado intermediário no motor e no parser AST:
 * - `BRL`: valor monetário em R$ (ex.: `164.90`).
 * - `RATIO`: razão percentual adimensional onde `1.00 = 100%` (ex.: `0.0925` = 9,25%).
 * - `SCALAR`: escalar numérico neutro (ex.: multiplicadores ou contadores).
 */
export type FormulaValueUnit = "BRL" | "RATIO" | "SCALAR";

/**
 * Origem auditável de cada valor utilizado em uma simulação / snapshot.
 */
export type ValueOrigin =
  | "api_ml"
  | "ml_derived_estimate"
  | "ml_live_quote_readonly"
  | "shopee_store_rule"
  | "shopee_orders_avg_reference"
  | "manual"
  | "simulation_override"
  | "protheus"
  | "erp_product_computed"
  | "erp_kit_weighted"
  | "profile_default";

export interface SourcedValue<T = string> {
  value: T;
  origin: ValueOrigin;
  updatedAt?: string | null;
  isEstimate?: boolean;
  isStale?: boolean;
  notes?: string | null;
}

export interface CustomFormulaParameter {
  value: string; // Razão `0..1` ou valor em R$ em string decimal canônica
  unit: FormulaValueUnit;
  label: string;
}

/**
 * Parâmetros fiscais de uma versão de perfil.
 * Todas as alíquotas são armazenadas como strings decimais canônicas em razão `0..1`
 * (ex.: `"0.0925"` = 9,25%, `"0.7738"` = 77,38%), sem `float` binário.
 */
export interface PricingProfileParameters {
  pisCofinsEntrada: string;
  pisCofinsVenda: string;
  icmsEntrada: string;
  icmsVenda: string;
  creditoPresumidoIcms: string | null;
  creditoPresumidoTipo: PresumedCreditType;
  difalMedia: string;
  customParams?: Record<string, CustomFormulaParameter>;
}

export interface PricingProfileDefinition {
  id: string;
  slug: string;
  name: string;
  description?: string | null;
  versionNumber: number;
  family: PricingFamily;
  costType: CostInputType;
  ipiType: IpiInputType;
  parameters: PricingProfileParameters;
  formulaVersionId?: string | null;
  isSystemDefault: boolean;
  isActive: boolean;
  validFrom?: string | null;
  validTo?: string | null;
}

export type BreakdownCategory =
  | "price"
  | "cost"
  | "tax_credit"
  | "tax_sale"
  | "marketplace_fee"
  | "shipping"
  | "rebate"
  | "net_revenue"
  | "margin";

export interface FormulaStepDefinition {
  id: string;
  label: string;
  expression: string;
  unit: FormulaValueUnit;
  category?: BreakdownCategory;
}

/**
 * Contrato explícito de saídas obrigatórias de qualquer fórmula (padrão ou editada pelo usuário).
 *
 * Para funcionar nos dois sentidos (`Preço → Margem` e `Margem → Preço`):
 * - `custo_base` (`BRL`): custo efetivo deduzido da receita líquida (ex.: `custo_com_credito` no TTD, `custo` no CS).
 * - `imposto_venda` (`BRL`): total de impostos incidentes sobre a venda em R$.
 * - `receita_liquida` (`BRL`): receita líquida antes de abater `custo_base`.
 * - `margem_rs` (`BRL`): margem de contribuição em R$ (`receita_liquida - custo_base`).
 * - `margem_pct` (`RATIO`): margem principal sobre a receita líquida (`margem_rs / receita_liquida` quando `receita_liquida > 0`).
 *
 * Sentido `Margem → Preço` em fórmulas customizadas:
 * - Se `reversePriceExpression` for informada, o motor avalia a expressão e valida o preço obtido
 *   no sentido direto; se divergir ou não existir `reversePriceExpression`, aciona automaticamente
 *   o solver numérico seguro em ponto fixo (`solveCustomFormulaReversePrice`) dentro de `[R$ 0,01 .. R$ 10.000.000,00]`
 *   com orçamento estrito de iterações e tempo, emitindo avisos explícitos se detectar descontinuidade
 *   (`if(...)`) ou não-monotonicidade.
 */
export interface PricingFormulaOutputBindings {
  custo_base: string;
  imposto_venda: string;
  receita_liquida: string;
  margem_rs: string;
  margem_pct: string;
}

export interface PricingFormulaDefinition {
  id: string;
  slug: string;
  name: string;
  versionNumber: number;
  status: "draft" | "published" | "archived";
  isSystemDefault: boolean;
  steps: FormulaStepDefinition[];
  outputs: PricingFormulaOutputBindings;
  reversePriceExpression?: string | null;
}

export type FormulaValidationIssueCode =
  | "EMPTY_EXPRESSION"
  | "EXPRESSION_TOO_LONG"
  | "AST_TOO_DEEP"
  | "AST_TOO_MANY_NODES"
  | "SYNTAX_ERROR"
  | "FORBIDDEN_IDENTIFIER"
  | "UNKNOWN_VARIABLE"
  | "UNKNOWN_FUNCTION"
  | "INVALID_FUNCTION_ARITY"
  | "DUPLICATE_STEP_ID"
  | "RESERVED_INPUT_SHADOWED"
  | "CIRCULAR_DEPENDENCY"
  | "MISSING_OUTPUT_BINDING"
  | "POTENTIAL_DIVISION_BY_ZERO"
  | "UNIT_MISMATCH";

export interface FormulaValidationIssue {
  code: FormulaValidationIssueCode;
  severity: "error" | "warning";
  stepId?: string;
  message: string;
}

export interface FormulaValidationResult {
  valid: boolean;
  orderedStepIds: string[];
  inferredUnits: Record<string, FormulaValueUnit>;
  issues: FormulaValidationIssue[];
}

/**
 * Regra configurável de faixa de preço/peso para taxa fixa e frete do marketplace.
 * Nenhuma alíquota fica hardcoded no motor: as faixas entram como dados configuráveis.
 */
export interface MarketplaceFeeTier {
  id: string;
  label: string;
  minPrice: string; // inclusivo (BRL)
  maxPrice: string | null; // exclusivo (BRL); `null` = sem teto
  maxWeightGrams?: number | null; // opcional para tabela de frete por peso
  listingType?: "classic" | "premium" | "any";
  commissionPctPoints?: string | null; // ex.: `"11.5"`, `"20.0"` (pontos percentuais `0..100`)
  fixedFeeRs: string; // BRL
  commissionCapRs?: string | null; // teto opcional da comissão variável + fixa em R$ (ex.: Shopee)
  sellerShippingRs?: string | null; // BRL quando frete grátis obrigatório ou tabela da faixa
  freeShippingMandatory?: boolean;
}

export interface MarketplaceFeeRuleSet {
  id: string;
  platform: PricingPlatform;
  storeKey?: string | null;
  name: string;
  origin: ValueOrigin;
  updatedAt?: string | null;
  tiers: MarketplaceFeeTier[];
}

export interface BandChangeNotice {
  previousBandId: string | null;
  previousBandLabel: string | null;
  newBandId: string;
  newBandLabel: string;
  previousFixedFeeRs: string;
  newFixedFeeRs: string;
  previousShippingRs: string;
  newShippingRs: string;
  previousCommissionPctPoints: string;
  newCommissionPctPoints: string;
  iterationsUsed: number;
  oscillationResolvedAtBoundary: boolean;
  message: string;
}

export type CalculationWarningCode =
  | "LOSS_NET_REVENUE_NON_POSITIVE"
  | "NEGATIVE_MARGIN"
  | "STALE_MARKETPLACE_DATA"
  | "ML_DERIVED_FIXED_FEE_ESTIMATE"
  | "SHOPEE_RULE_FEE_ESTIMATE"
  | "PROMO_PRICE_ACTIVE"
  | "FEE_OR_SHIPPING_BAND_CHANGED"
  | "BAND_OSCILLATION_RESOLVED_AT_FLOOR"
  | "PROTHEUS_DIVERGENCE_PENDING"
  | "KIT_WITHOUT_BOM_USING_MANUAL_COST"
  | "KIT_MIXED_OUTPUT_IPI_NEEDS_REVIEW"
  | "VARIATION_PENDING_SYNC"
  | "CUSTOM_FORMULA_PIECEWISE_DISCONTINUITY"
  | "CUSTOM_FORMULA_NON_MONOTONIC";

export interface CalculationWarning {
  code: CalculationWarningCode;
  severity: "info" | "warning" | "critical";
  message: string;
}

export type PendingReasonCode =
  | "MISSING_PROFILE"
  | "MISSING_COST"
  | "MISSING_IPI"
  | "KIT_COMPONENT_MISSING_COST"
  | "KIT_COMPONENT_MISSING_IPI"
  | "VARIATION_GRANULARITY_PENDING";

export interface BreakdownLineItem {
  key: string;
  label: string;
  category: BreakdownCategory;
  unit: FormulaValueUnit;
  amount: string; // string decimal canônica (2 casas p/ BRL, 4-6 p/ RATIO)
  formatted: string; // formatado pt-BR (`R$ 164,90` ou `9,25%`)
  shareOfPricePct: string | null; // quanto % do preço cheio este item representa (`"11.50"` -> `11,50%`)
  origin?: ValueOrigin;
}

export interface MarketplaceFeeInputs {
  /**
   * Taxa de comissão do marketplace em **pontos percentuais `0..100`** (ex.: `"11.5"` para 11,5%),
   * espelhando `ml_sale_options.sale_fee_pct` e `my_listings.sale_fee_pct`.
   */
  commissionPctPoints: DecimalInput;
  /**
   * Valor monetário em R$ da comissão variável (`sale_fee_amount` sem taxa fixa) retornado pela API ou calculado sobre o preço.
   */
  commissionAmountRs?: string;
  commissionOrigin?: ValueOrigin;
  commissionUpdatedAt?: string | null;

  /**
   * Taxa fixa por item cobrada pelo marketplace em R$ (padrão `"0"`).
   */
  fixedFeeRs?: DecimalInput;
  fixedFeeOrigin?: ValueOrigin;

  /**
   * Frete pago pelo vendedor em R$ (padrão `"0"`).
   */
  sellerShippingRs?: DecimalInput;
  shippingOrigin?: ValueOrigin;

  /**
   * Retorno / subsídio manual do marketplace em R$ ("Retorno ML" da planilha, padrão `"0"`).
   */
  marketplaceRebateRs?: DecimalInput;
  rebateOrigin?: ValueOrigin;

  listingType?: "classic" | "premium" | "any";
  weightGrams?: number | null;
  freeShipping?: boolean | null;
  lastSyncedAt?: string | null;
}

export interface SkuCostInputs {
  /**
   * Custo unitário do produto em R$ (`null` ou `undefined` => pendência `MISSING_COST`).
   */
  costRs: DecimalInput | null | undefined;
  costOrigin?: ValueOrigin;
  costUpdatedAt?: string | null;

  /**
   * Alíquota de IPI em **pontos percentuais `0..100`** (ex.: `"9.75"` para 9,75%, `"0"` para isento/0%).
   * `null` ou `undefined` => pendência `MISSING_IPI` (diferencia 0% confirmado de ausência de dado).
   */
  ipiPctPoints: DecimalInput | null | undefined;
  ipiOrigin?: ValueOrigin;
  ipiUpdatedAt?: string | null;

  hasProtheusDivergence?: boolean;
  extraWarnings?: CalculationWarning[];
  extraPendingReasons?: PendingReasonCode[];
}

export interface ForwardCalculationInput {
  profile: PricingProfileDefinition | null | undefined;
  customFormula?: PricingFormulaDefinition | null;
  priceRs: DecimalInput;
  priceMode?: "active_promo" | "base_full" | "simulation_custom";
  baseFullPriceRs?: DecimalInput | null;
  skuCost: SkuCostInputs;
  marketplace: MarketplaceFeeInputs;
  staleThresholdHours?: number;
  nowIso?: string;
}

export interface ForwardPendingResult {
  status: "pending";
  pendingReasons: PendingReasonCode[];
  warnings: CalculationWarning[];
  message: string;
}

export interface ForwardCalculatedResult {
  status: "ok";
  family: PricingFamily;
  profileId: string;
  profileVersion: number;
  formulaVersionId: string | null;

  priceRs: string;
  priceFormatted: string;

  baseCostRs: string; // `custo_com_credito` na TTD; `custo` na CS
  salesTaxesRs: string;
  marketplaceCommissionRs: string;
  fixedFeeRs: string;
  sellerShippingRs: string;
  marketplaceRebateRs: string;

  netRevenueRs: string;
  netRevenueFormatted: string;
  marginRs: string;
  marginRsFormatted: string;

  /**
   * Definição oficial principal da empresa: `margem_rs / receita_liquida` (em pontos `0..100`, ex.: `"45.06"`).
   * Quando `receita_liquida <= 0` (`isLoss === true`), é obrigatoriamente `null` (nunca exibe `%` absurdo ou `#DIV/0!`).
   */
  marginPctOnNetRevenue: string | null;
  marginPctOnNetRevenueFormatted: string | null;

  /**
   * Indicador secundário rotulado: `margem_rs / preco` (em pontos `0..100`).
   * Também fica `null` quando `isLoss === true` ou `preco <= 0`.
   */
  marginPctOnPrice: string | null;
  marginPctOnPriceFormatted: string | null;

  isLoss: boolean;
  lossAlertMessage: string | null;

  intermediateSteps: Record<string, Decimal>;
  breakdown: BreakdownLineItem[];
  warnings: CalculationWarning[];
  inputSnapshot: Record<string, SourcedValue<string>>;
}

export type ForwardCalculationResult = ForwardPendingResult | ForwardCalculatedResult;

export interface ReverseCalculationInput {
  profile: PricingProfileDefinition | null | undefined;
  customFormula?: PricingFormulaDefinition | null;
  /**
   * Margem desejada sobre a receita líquida em **pontos percentuais `0..100`** (ex.: `"45.06"` para 45,06%).
   */
  targetMarginPctPoints: DecimalInput;
  skuCost: SkuCostInputs;
  marketplace: MarketplaceFeeInputs;
  currentListingPriceRs?: DecimalInput | null;
  feeRuleSet?: MarketplaceFeeRuleSet | null;
  psychologicalRounding?: PsychologicalRoundingMode;
  staleThresholdHours?: number;
  nowIso?: string;
}

export interface ReverseImpossibleResult {
  status: "impossible";
  reasonCode: "TARGET_MARGIN_GTE_100" | "NON_POSITIVE_DENOMINATOR" | "SOLVER_NO_FEASIBLE_PRICE";
  message: string;
  warnings: CalculationWarning[];
}

export interface ReverseCalculatedResult {
  status: "ok";
  exactPriceRs: string;
  exactPriceFormatted: string;
  exactForward: ForwardCalculatedResult;

  roundingStrategy: PsychologicalRoundingMode;
  suggestedPriceRs: string;
  suggestedPriceFormatted: string;
  /**
   * Margem real recalculada após aplicar o arredondamento psicológico (e eventual faixa naquele preço).
   */
  realMarginAtSuggestedPrice: ForwardCalculatedResult;

  bandChange: BandChangeNotice | null;
  solverMethod: "analytical" | "numerical_secant_bisection";
  warnings: CalculationWarning[];
}

export type ReverseCalculationResult =
  | ForwardPendingResult
  | ReverseImpossibleResult
  | ReverseCalculatedResult;

export interface SavedSimulationSnapshot {
  canonicalListingKey: string;
  profileId: string;
  profileVersion: number;
  profileSnapshot: PricingProfileDefinition;
  formulaSnapshot: PricingFormulaDefinition | null;
  mode: "price_to_margin" | "margin_to_price";
  inputs: {
    priceRs?: string;
    targetMarginPctPoints?: string;
    psychologicalRounding?: PsychologicalRoundingMode;
    skuCost: SkuCostInputs;
    marketplace: MarketplaceFeeInputs;
  };
  sourcedSnapshot: Record<string, SourcedValue<string>>;
  forwardResult: ForwardCalculatedResult;
  savedAt: string;
}
